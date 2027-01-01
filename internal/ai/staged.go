package ai

import (
	"context"
	"maps"
	"path"
	"slices"
	"strings"
	"sync"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// staged is the vault as a run leaves it: the files from when it started, the
// open page with text that is not saved yet, and the changes of the run so far.
// The tools read from it, and nothing of it is ever written here.
//
// Concurrent reads are safe: mu protects entries (never held across docs I/O),
// while work.desk (an RWMutex) serializes mutations against concurrent reads.
type staged struct {
	mu      sync.RWMutex
	docs    library
	entries map[string]vault.Entry // by ID. One without a revision is new.
	drafts  map[string]*draft      // notes and text files that differ from what is saved
	sources map[string]version     // what a new copy is made of, by its ID
	// Attachments that go back to an older version, with the action for it. A draft of
	// one has the text of that version.
	older map[string]VaultAction
	// Files that the run takes out of the trash, with the ID of the file or folder that
	// it restored for that. In the vault they are there until the run is over.
	returned map[string]string
	linkOnly map[string]bool // files that the owner shared by name only
	moved    bool            // some paths are not those of the vault
	// What the run collapses and opens, by the ID of the note and the key of the section.
	folds map[string]map[string]bool
}

// version is the content of an attachment in the vault: that of one of its revisions,
// or without one the newest.
type version struct {
	id       string
	revision int64
}

func stage(docs library) *staged {
	s := &staged{
		docs: docs, entries: map[string]vault.Entry{}, drafts: map[string]*draft{}, sources: map[string]version{},
		older: map[string]VaultAction{}, returned: map[string]string{}, linkOnly: map[string]bool{},
		folds: map[string]map[string]bool{},
	}
	tree, _ := docs.Tree()
	for _, e := range tree {
		s.entries[e.ID] = e
	}
	return s
}

// open is the note in the owner's editor, with its text there.
func (s *staged) open(doc vault.Document, text string) {
	doc.Threads = vault.FollowThreads(doc.Threads, doc.Text, text, doc.Revision)
	doc.Text, doc.Size = text, int64(len(text))
	s.drafts[doc.ID] = newDraft(doc)
	s.setEntry(doc.Entry)
}

func (s *staged) setEntry(e vault.Entry) {
	s.mu.Lock()
	s.entries[e.ID] = e
	s.mu.Unlock()
}

func (s *staged) deleteEntry(id string) {
	s.mu.Lock()
	delete(s.entries, id)
	s.mu.Unlock()
}

func problem(code, message string) error { return &tools.Problem{Code: code, Message: message} }

var (
	errLinkOnly = problem("link_only", "The owner shared this file as a link only. Its contents are not available.")
	errGoesBack = problem("not_saved", "This file goes back to an older version when your answer is done, because the text that it has now can't be changed. Change the older one in the next request.")
)

// readable tells what keeps the model from the contents of a file.
func (s *staged) readable(id string) error {
	if s.linkOnly[id] {
		return errLinkOnly
	}
	return nil
}

func (s *staged) Tree() ([]vault.Entry, int64) {
	s.mu.RLock()
	entries := make([]vault.Entry, 0, len(s.entries))
	for _, e := range s.entries {
		entries = append(entries, e)
	}
	s.mu.RUnlock()
	vault.SortEntries(entries)
	return entries, 0
}

// paths are those of all files, by their IDs.
func (s *staged) paths() map[string]string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	paths := map[string]string{}
	for id, e := range s.entries {
		if !e.Deleted && e.Kind != vault.KindFolder {
			paths[id] = e.Path
		}
	}
	return paths
}

func (s *staged) Lookup(id string) (vault.Entry, bool) {
	s.mu.RLock()
	e, ok := s.entries[id]
	s.mu.RUnlock()
	return e, ok
}

func (s *staged) Read(id string) (vault.Document, error) {
	s.mu.RLock()
	e, ok := s.entries[id]
	s.mu.RUnlock()
	if !ok || e.Deleted {
		return vault.Document{}, vault.ErrNotFound
	}
	if err := s.readable(id); err != nil {
		return vault.Document{}, err
	}
	if d := s.drafts[id]; d != nil {
		doc := d.Document
		doc.Path, doc.Threads = e.Path, slices.Clone(d.Threads)
		return doc, nil
	}
	doc, err := s.docs.Read(id)
	if err != nil && s.returned[id] != "" {
		doc, err = s.docs.Trashed(id)
	}
	if err != nil {
		return doc, err
	}
	// It can have changed since the run started.
	doc.Path, doc.Deleted, doc.TrashGroup = e.Path, false, ""
	if doc.Entry != e {
		s.mu.Lock()
		if cur, ok := s.entries[id]; ok && !cur.Deleted && s.drafts[id] == nil {
			doc.Path = cur.Path
			s.entries[id] = doc.Entry
		}
		s.mu.Unlock()
	}
	return doc, nil
}

// source is where the vault has the content of an attachment that has no draft.
func (s *staged) source(id string) version {
	if back, ok := s.older[id]; ok && s.drafts[id] == nil {
		return version{id, back.Revision}
	}
	return s.saved(id)
}

// saved is where the vault has the content that an attachment had before the run changed it.
func (s *staged) saved(id string) version {
	if from, ok := s.sources[id]; ok {
		return from
	}
	// What is in the trash can only be read as one of its versions.
	if saved, ok := s.docs.Lookup(id); ok && saved.Deleted && s.returned[id] != "" {
		return version{id, saved.Revision}
	}
	return version{id: id}
}

// open reads an attachment of the vault, or one of its versions.
func (v version) open(docs library) (vault.Content, vault.Entry, error) {
	if v.revision > 0 {
		return docs.AssetVersion(v.id, v.revision)
	}
	return docs.Asset(v.id)
}

func (s *staged) Asset(id string) (vault.Content, vault.Entry, error) {
	s.mu.RLock()
	e, ok := s.entries[id]
	s.mu.RUnlock()
	if !ok || e.Deleted {
		return nil, vault.Entry{}, vault.ErrNotFound
	}
	if err := s.readable(id); err != nil {
		return nil, vault.Entry{}, err
	}
	if d := s.drafts[id]; d != nil {
		return written{strings.NewReader(d.Text)}, e, nil
	}
	from := s.source(id)
	f, now, err := from.open(s.docs)
	if err != nil {
		return nil, vault.Entry{}, err
	}
	if from.revision == 0 && e.Hash != now.Hash { // as in Read
		e.Hash, e.Size, e.Revision = now.Hash, now.Size, now.Revision
		if from.id != id {
			e.Revision = 0
		}
		s.mu.Lock()
		if cur, ok := s.entries[id]; ok && !cur.Deleted && s.drafts[id] == nil {
			cur.Hash, cur.Size, cur.Revision = e.Hash, e.Size, e.Revision
			s.entries[id] = cur
			e = cur
		}
		s.mu.Unlock()
	}
	return f, e, nil
}

// written is the content of a text file that the run changed.
type written struct{ *strings.Reader }

func (written) Close() error { return nil }

// Find searches what is saved. The text of a draft can be different by now.
func (s *staged) Find(ctx context.Context, query, folder, tag string) []vault.Hit {
	within := folder
	if s.moved {
		within = ""
	}
	// The vault also looks into the files that the owner shared by name only.
	found := slices.DeleteFunc(s.docs.Find(ctx, query, within, tag), func(h vault.Hit) bool { return s.linkOnly[h.ID] })
	hits := slices.DeleteFunc(s.hits(found), func(h vault.Hit) bool {
		return !tools.Inside(folder, h.Path)
	})
	return append(s.named(query, folder, tag), hits...)
}

// SemanticSearch finds conceptually related saved notes, keeping link-only files private.
func (s *staged) SemanticSearch(ctx context.Context, query, folder string) ([]vault.Hit, error) {
	within := folder
	if s.moved {
		within = ""
	}
	found, err := s.docs.SemanticSearch(ctx, query, within)
	found = slices.DeleteFunc(found, func(h vault.Hit) bool { return s.linkOnly[h.ID] })
	return slices.DeleteFunc(s.hits(found), func(h vault.Hit) bool {
		return !tools.Inside(folder, h.Path)
	}), err
}

// named finds the files that the owner shared by name only: those with all words
// of the query in their path. Whether one is found must not tell what is in it,
// so its text counts for nothing, and no tag finds it.
func (s *staged) named(query, folder, tag string) []vault.Hit {
	if strings.TrimPrefix(strings.TrimSpace(tag), "#") != "" {
		return nil
	}
	words := strings.Fields(strings.ToLower(links.Form(query)))
	var hits []vault.Hit
	s.mu.RLock()
	for id := range s.linkOnly {
		e, ok := s.entries[id]
		name := strings.ToLower(links.Form(e.Path))
		if !ok || e.Deleted || !tools.Inside(folder, e.Path) || slices.ContainsFunc(words, func(word string) bool { return !strings.Contains(name, word) }) {
			continue
		}
		hits = append(hits, vault.Hit{ID: id, Path: e.Path, Excerpt: e.Path})
	}
	s.mu.RUnlock()
	slices.SortFunc(hits, func(a, b vault.Hit) int { return strings.Compare(a.Path, b.Path) })
	return hits
}

func (s *staged) hits(found []vault.Hit) []vault.Hit {
	var hits []vault.Hit
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, h := range found {
		e, ok := s.entries[h.ID]
		if !ok || e.Deleted {
			continue
		}
		nameOnly := h.Excerpt == h.Path || s.linkOnly[h.ID]
		if d := s.drafts[h.ID]; d != nil && !nameOnly {
			at := strings.Index(d.Text, h.Excerpt)
			if nameOnly = at < 0; !nameOnly {
				h.From = offset.UTF16(d.Text[:at])
			}
		}
		if h.Path = e.Path; nameOnly {
			h.Excerpt, h.From = e.Path, 0
		}
		hits = append(hits, h)
	}
	return hits
}

// AssetVersion opens an older version. What the run changes has none yet.
func (s *staged) AssetVersion(id string, revision int64) (vault.Content, vault.Entry, error) {
	if s.linkOnly[id] {
		return nil, vault.Entry{}, errLinkOnly
	}
	return s.docs.AssetVersion(id, revision)
}

// Tags leaves out the notes that the owner shared by name only: their tags are
// in their text.
func (s *staged) Tags() []vault.Tag {
	var tags []vault.Tag
	for _, t := range s.docs.Tags() {
		t.Notes = slices.DeleteFunc(slices.Clone(t.Notes), func(id string) bool { return s.linkOnly[id] })
		if len(t.Notes) > 0 {
			tags = append(tags, t)
		}
	}
	return tags
}

// Links leaves out what is in the text of a file that the owner shared by name
// only: where it leads, and that it leads to another file. What other notes say
// about it is theirs.
func (s *staged) Links(id string) vault.References {
	refs := s.docs.Links(id)
	if s.linkOnly[id] {
		refs.Outbound = nil
	}
	refs.Inbound = slices.DeleteFunc(refs.Inbound, func(h vault.Hit) bool { return s.linkOnly[h.ID] })
	return vault.References{Inbound: s.hits(refs.Inbound), Outbound: s.hits(refs.Outbound)}
}

func (s *staged) History(id string, before int64, limit int) ([]vault.Revision, error) {
	if s.linkOnly[id] {
		return nil, errLinkOnly
	}
	return s.docs.History(id, before, limit)
}

func (s *staged) Folds(id string) (map[string]bool, error) {
	folds, err := s.docs.Folds(id)
	if err == nil {
		maps.Copy(folds, s.folds[id])
	}
	return folds, err
}

func (s *staged) EntrySizes(id string) ([]vault.KeptSize, error) {
	return s.docs.EntrySizes(id)
}

func (s *staged) Relocate(text, from, to string) string { return s.docs.Relocate(text, from, to) }

// draft is the note to change.
func (s *staged) draft(id string) (*draft, error) {
	if d := s.drafts[id]; d != nil {
		return d, nil
	}
	doc, err := s.Read(id)
	if err != nil {
		return nil, err
	}
	d := newDraft(doc)
	s.drafts[id] = d
	return d, nil
}

// at is what is at a path.
func (s *staged) at(name string) (vault.Entry, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, e := range s.entries {
		if !e.Deleted && e.Path == name {
			return e, true
		}
	}
	return vault.Entry{}, false
}

// put sets an entry and makes the folders above it.
func (s *staged) put(e vault.Entry) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for parent := path.Dir(e.Path); parent != "."; parent = path.Dir(parent) {
		exists := false
		for _, cur := range s.entries {
			if !cur.Deleted && cur.Path == parent {
				exists = true
				break
			}
		}
		if exists {
			break
		}
		id := "folder:" + parent
		s.entries[id] = vault.Entry{ID: id, Path: parent, Kind: vault.KindFolder}
	}
	s.entries[e.ID] = e
}

// change changes an entry, and what is in it together with it.
func (s *staged) change(e vault.Entry, change func(*vault.Entry)) {
	next := e
	change(&next)
	if e.Kind == vault.KindFolder {
		s.mu.Lock()
		for id, child := range s.entries {
			rest, inside := strings.CutPrefix(child.Path, e.Path+"/")
			// Another folder can have been trashed from the same path before.
			if !inside || child.Deleted != e.Deleted || e.Deleted && child.TrashGroup != e.TrashGroup {
				continue
			}
			child.Path, child.Deleted, child.TrashGroup = next.Path+"/"+rest, next.Deleted, next.TrashGroup
			s.entries[id] = child
			if e.Deleted && !next.Deleted {
				s.returns(id, e.ID)
			}
		}
		s.mu.Unlock()
	}
	s.put(next)
	if e.Deleted && !next.Deleted {
		s.returns(e.ID, e.ID)
	}
}

// returns notes that a file comes out of the trash with another one, or by itself. It
// does so once, also when the run trashes and restores it again.
func (s *staged) returns(id, with string) {
	if saved, ok := s.docs.Lookup(id); ok && saved.Deleted && s.returned[id] == "" {
		s.returned[id] = with
	}
}
