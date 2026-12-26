package vault

import (
	"bytes"
	"encoding/json"
	"errors"
	"io/fs"
	"path"
	"slices"
	"strings"
	"time"
)

// What a vault says about its files to another installation and to the Git backup,
// which both read it: the entries in ManifestFile, and the comments of a note in its
// ThreadFile.
const (
	ManifestFile    = ".workspace/manifest.json"
	ManifestVersion = 1
	ThreadDir       = ".workspace/threads/"
)

// Portable is an entry as the manifest has it.
type Portable struct {
	Entry
	UpdatedAt time.Time `json:"updatedAt"`
}

// Manifest is the content of ManifestFile.
type Manifest struct {
	Version int        `json:"version"`
	Entries []Portable `json:"entries"`
}

// ThreadFile is where the comments of a note are.
func ThreadFile(id string) string { return ThreadDir + id + ".json" }

func (s *Store) writeJSON(p string, v any) error {
	buf, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if st, err := inspect(s.root, p); err == nil {
		if st.IsDir() {
			return errors.New("metadata path occupied")
		}
		if st.Size() == int64(len(buf)) {
			old, e := s.root.ReadFile(p)
			if e != nil {
				return e
			}
			if bytes.Equal(old, buf) {
				return nil
			}
		}
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return atomicFile(s.root, p, bytes.NewReader(buf), true)
}

func (s *Store) writeManifest(heads map[string]*item) error {
	m := Manifest{Version: ManifestVersion, Entries: make([]Portable, 0, len(heads))}
	for _, h := range heads {
		if !h.Deleted {
			m.Entries = append(m.Entries, Portable{h.Entry, h.UpdatedAt})
		}
	}
	slices.SortFunc(m.Entries, func(a, b Portable) int { return strings.Compare(a.Path, b.Path) })
	return s.writeJSON(ManifestFile, m)
}

func (s *Store) writeThreads(h *item) error {
	if h.Kind != KindNote {
		return nil
	}
	p := ThreadFile(h.ID)
	if h.Deleted || len(h.Threads) == 0 {
		if old := s.items[h.ID]; !h.Deleted && (old == nil || len(old.Threads) == 0) {
			return nil
		}
		if _, err := inspect(s.root, p); errors.Is(err, fs.ErrNotExist) {
			return nil
		} else if err != nil {
			return err
		}
		if err := s.root.Remove(p); err != nil {
			return err
		}
		return syncDir(s.root, path.Dir(p))
	}
	return s.writeJSON(p, h.Threads)
}

func (s *Store) readPortable(p string, out any) error {
	st, err := inspect(s.root, p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !st.Mode().IsRegular() {
		return errors.New("invalid metadata file")
	}
	data, err := s.root.ReadFile(p)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}
