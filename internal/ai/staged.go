package ai

import (
	"context"
	"path"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// staged is the vault as a run leaves it: the files from when it started, the
// open page with text that is not saved yet, and the changes of the run so far.
// The tools read from it, and nothing of it is ever written here.
type staged struct {
	docs    tools.Files
	entries map[string]vault.Entry // by ID. One without a revision is new.
	drafts  map[string]*draft      // notes and text files that differ from what is saved
	sources map[string]string      // from a new copy to the attachment it is made of
	// Files that the owner shared by name only, and those whose content comes
	// back with the run.
	linkOnly, returning map[string]bool
	moved               bool // some paths are not those of the vault
}

func stage(docs tools.Files) *staged {
	s := &staged{
		docs: docs, entries: map[string]vault.Entry{}, drafts: map[string]*draft{}, sources: map[string]string{},
		linkOnly: map[string]bool{}, returning: map[string]bool{},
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
	s.entries[doc.ID] = doc.Entry
}

func problem(code, message string) error { return &tools.Problem{Code: code, Message: message} }

var (
	errLinkOnly  = problem("link_only", "The owner shared this file as a link only. Its contents are not available.")
	errReturning = problem("not_saved", "This file comes back when your answer is done. Work on its contents in the next request.")
)

// readable tells what keeps the model from the contents of a file.
func (s *staged) readable(id string) error {
	switch {
	case s.linkOnly[id]:
		return errLinkOnly
	case s.returning[id]:
		return errReturning
	}
	return nil
}

func (s *staged) Tree() ([]vault.Entry, int64) {
	entries := make([]vault.Entry, 0, len(s.entries))
	for _, e := range s.entries {
		entries = append(entries, e)
	}
	vault.SortEntries(entries)
	return entries, 0
}

// paths are those of all files, by their IDs.
func (s *staged) paths() map[string]string {
	paths := map[string]string{}
	for id, e := range s.entries {
		if !e.Deleted && e.Kind != vault.KindFolder {
			paths[id] = e.Path
		}
	}
	return paths
}

func (s *staged) Lookup(id string) (vault.Entry, bool) {
	e, ok := s.entries[id]
	return e, ok
}

func (s *staged) Read(id string) (vault.Document, error) {
	e, ok := s.entries[id]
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
	if err != nil {
		return doc, err
	}
	// It can have changed since the run started.
	doc.Path = e.Path
	s.entries[id] = doc.Entry
	return doc, nil
}

func (s *staged) Asset(id string) (vault.Content, vault.Entry, error) {
	e, ok := s.entries[id]
	if !ok || e.Deleted {
		return nil, vault.Entry{}, vault.ErrNotFound
	}
	if err := s.readable(id); err != nil {
		return nil, vault.Entry{}, err
	}
	if d := s.drafts[id]; d != nil {
		return written{strings.NewReader(d.Text)}, e, nil
	}
	source := id
	if from, ok := s.sources[id]; ok {
		source = from
	}
	f, now, err := s.docs.Asset(source)
	if err != nil {
		return nil, vault.Entry{}, err
	}
	if e.Hash != now.Hash { // as in Read
		e.Hash, e.Size, e.Revision = now.Hash, now.Size, now.Revision
		if source != id {
			e.Revision = 0
		}
		s.entries[id] = e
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

// named finds the files that the owner shared by name only: those with all words
// of the query in their path. Whether one is found must not tell what is in it,
// so its text counts for nothing, and no tag finds it.
func (s *staged) named(query, folder, tag string) []vault.Hit {
	if strings.TrimPrefix(strings.TrimSpace(tag), "#") != "" {
		return nil
	}
	words := strings.Fields(strings.ToLower(links.Form(query)))
	var hits []vault.Hit
	for id := range s.linkOnly {
		e, ok := s.entries[id]
		name := strings.ToLower(links.Form(e.Path))
		if !ok || e.Deleted || !tools.Inside(folder, e.Path) || slices.ContainsFunc(words, func(word string) bool { return !strings.Contains(name, word) }) {
			continue
		}
		hits = append(hits, vault.Hit{ID: id, Path: e.Path, Excerpt: e.Path})
	}
	slices.SortFunc(hits, func(a, b vault.Hit) int { return strings.Compare(a.Path, b.Path) })
	return hits
}

func (s *staged) hits(found []vault.Hit) []vault.Hit {
	var hits []vault.Hit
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
	for _, e := range s.entries {
		if !e.Deleted && e.Path == name {
			return e, true
		}
	}
	return vault.Entry{}, false
}

// free tells whether something can be put at a path, under the same rules as in
// the vault.
func (s *staged) free(name string, kind vault.Kind) error {
	if !vault.ValidPath(name) {
		return problem("invalid_destination", "This is not a valid path.")
	}
	if kind != vault.KindFolder && strings.EqualFold(path.Ext(name), ".md") != (kind == vault.KindNote) {
		return problem("invalid_destination", "The path of a note ends in .md, and that of no other file.")
	}
	if _, taken := s.at(name); taken {
		return problem("exists", "There is already a file or folder at "+name+". Choose another path.")
	}
	for parent := path.Dir(name); parent != "."; parent = path.Dir(parent) {
		if e, ok := s.at(parent); ok {
			if e.Kind != vault.KindFolder {
				return problem("invalid_destination", parent+" is not a folder.")
			}
			return nil
		}
	}
	return nil
}

// put sets an entry and makes the folders above it.
func (s *staged) put(e vault.Entry) {
	for parent := path.Dir(e.Path); parent != "."; parent = path.Dir(parent) {
		if _, ok := s.at(parent); ok {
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
		for id, child := range s.entries {
			rest, inside := strings.CutPrefix(child.Path, e.Path+"/")
			// Another folder can have been trashed from the same path before.
			if !inside || child.Deleted != e.Deleted || e.Deleted && child.TrashGroup != e.TrashGroup {
				continue
			}
			child.Path, child.Deleted, child.TrashGroup = next.Path+"/"+rest, next.Deleted, next.TrashGroup
			s.entries[id] = child
			s.returns(id)
		}
	}
	s.put(next)
	s.returns(e.ID)
}

// returns notes that a file comes out of the trash, where nothing reads it.
func (s *staged) returns(id string) {
	if saved, ok := s.docs.Lookup(id); ok && saved.Deleted {
		s.returning[id] = true
	}
}
