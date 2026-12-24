package vault

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
)

// Apply makes a change, or merges it with those that the client hadn't seen.
// An operation that was applied before returns its first receipt.
func (s *Store) Apply(o Operation) (Receipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.finish(); err != nil {
		return Receipt{}, err
	}
	if o.Source == "" {
		o.Source = SourceBrowser
	}
	if err := checkIdentity(o); err != nil {
		return Receipt{}, err
	}
	digest, err := o.digest()
	if err != nil {
		return Receipt{}, err
	}
	if r, err := s.replay(o.OpID, digest); !errors.Is(err, ErrNotFound) {
		return r, err
	}
	if o.EntityID, err = s.uploadedAs(o); err != nil {
		return Receipt{}, err
	}
	if o.Kind == OpKindAsset && o.BaseRevision == 0 && o.ParentOpID == "" && s.items[o.EntityID] != nil {
		return Receipt{}, ErrStale
	}
	if err := s.catchUp(o); err != nil {
		return Receipt{}, err
	}
	w, err := s.attempt(o, digest)
	if errors.Is(err, errDiskChanged) {
		if err = s.reconcile(true); err != nil {
			return Receipt{}, err
		}
		w, err = s.attempt(o, digest)
	}
	if err != nil {
		return Receipt{}, err
	}
	h := s.items[w.b.Op.EntityID]
	return Receipt{OpID: o.OpID, Entry: h.Entry, Cursor: s.cursor, Merge: w.summary[h.ID], Text: h.Text}, nil
}

func (s *Store) attempt(o Operation, digest string) (*work, error) {
	w := s.begin(o, digest)
	if err := w.mutate(o); err != nil {
		return nil, err
	}
	return w, w.publish(nil)
}

func checkIdentity(o Operation) error {
	if !ValidID(o.EntityID) || o.OpID == "" || len(o.OpID) > 512 || o.DeviceID == "" || len(o.DeviceID) > 512 || o.BaseRevision < 0 || o.RestoreRevision < 0 {
		return reject("invalid operation identity or revision")
	}
	if strings.HasPrefix(o.OpID, implicitOp) {
		return reject("reserved operation ID")
	}
	return nil
}

// digest recognizes the same operation when it is sent again. The vault keeps
// it, so it must stay the same in later versions.
func (o Operation) digest() (string, error) {
	if o.RequestHash != "" {
		return o.RequestHash, nil
	}
	raw, err := json.Marshal(o)
	if err != nil {
		return "", err
	}
	digest := hash(raw) + ":" + string(o.Source)
	if o.Kind == OpKindAsset {
		digest += ":" + hash(o.Data)
	}
	return digest, nil
}

// uploadedAs returns the ID of the entry to change. It differs from the one in
// the operation when another device had uploaded the same file. See reuseUpload.
func (s *Store) uploadedAs(o Operation) (string, error) {
	if o.Source != SourceBrowser || s.items[o.EntityID] != nil {
		return o.EntityID, nil
	}
	var canonical string
	err := s.db.QueryRow(`SELECT canonical FROM vault_upload_aliases WHERE device=? AND provisional=?`, o.DeviceID, o.EntityID).Scan(&canonical)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return o.EntityID, nil
	case err != nil:
		return "", err
	case o.ParentOpID == "":
		return "", ErrStale
	}
	return canonical, nil
}

// catchUp takes over changes of the files before choosing a merge head, even if
// watcher delivery is still pending. An edit only needs its own file to be up
// to date, and every other operation the whole tree.
func (s *Store) catchUp(o Operation) error {
	if o.Kind == OpKindEdit || o.Kind == OpKindThread {
		h := s.items[o.EntityID]
		if h == nil || h.Deleted {
			return nil
		}
		if actual, err := token(s.root, h.Path); err == nil && actual == h.Hash {
			return nil
		}
		delete(s.observed, h.Path) // read it again in any case
	}
	return s.reconcile(false)
}
