package vault

import (
	"cmp"
	"maps"
	"slices"
	"strings"

	"folio/internal/links"
)

// index finds notes by their links and tags. It always belongs to the published
// heads of the store.
type index struct {
	paths   map[string]string // of the files that aren't in the trash
	links   *links.Index
	notes   map[string]indexed
	inbound map[string]map[string]bool // the notes that lead to a file, also in HTML tags
}

// indexed is what the index knows about a note. The references follow the paths
// of the vault, and the rest only depends on the text.
type indexed struct {
	links.Note
	hash   string
	search searchable
	refs   []links.Reference
}

func pathsFor(heads map[string]*item) map[string]string {
	paths := make(map[string]string, len(heads))
	for id, h := range heads {
		if !h.Deleted && h.Kind != KindFolder {
			paths[id] = h.Path
		}
	}
	return paths
}

// newIndex reads only the notes whose text the previous index doesn't know.
func newIndex(heads map[string]*item, previous index) index {
	x := index{paths: pathsFor(heads), notes: map[string]indexed{}, inbound: map[string]map[string]bool{}}
	x.links = links.NewIndex(x.paths)
	for id, h := range heads {
		if h.Kind == KindNote && !h.Deleted {
			x.put(h, previous.notes[id])
		}
	}
	return x
}

// update replaces what the index knows about a note that didn't move.
func (x index) update(h *item) {
	if h.Kind != KindNote || h.Deleted {
		return
	}
	known := x.notes[h.ID]
	for _, r := range known.refs {
		delete(x.inbound[r.ID], h.ID)
	}
	x.put(h, known)
}

func (x index) put(h *item, known indexed) {
	n := known
	if n.hash != h.Hash {
		n = indexed{Note: links.Read(h.Text), hash: h.Hash, search: newSearchable(h.Text)}
	}
	n.refs = x.links.References(n.Note, h.Path)
	for _, r := range n.refs {
		if x.inbound[r.ID] == nil {
			x.inbound[r.ID] = map[string]bool{}
		}
		x.inbound[r.ID][h.ID] = true
	}
	x.notes[h.ID] = n
}

// Tags lists the tags in use by name. Spellings that differ in case or in the form of an
// accent are one tag.
func (s *Store) Tags() []Tag {
	type group struct {
		spellings map[string]int
		notes     []string
	}
	groups := map[string]*group{}
	s.mu.RLock()
	for id, n := range s.index.notes {
		for _, t := range n.Tags {
			key := links.Fold(t.Name)
			g := groups[key]
			if g == nil {
				g = &group{spellings: map[string]int{}}
				groups[key] = g
			}
			g.spellings[t.Name]++
			g.notes = append(g.notes, id)
		}
	}
	s.mu.RUnlock()
	out := make([]Tag, 0, len(groups))
	for _, g := range groups {
		names := slices.SortedFunc(maps.Keys(g.spellings), func(a, b string) int {
			return cmp.Or(cmp.Compare(g.spellings[b], g.spellings[a]), strings.Compare(a, b))
		})
		slices.Sort(g.notes)
		out = append(out, Tag{names[0], g.notes})
	}
	slices.SortFunc(out, func(a, b Tag) int { return cmp.Or(natural(a.Name, b.Name), strings.Compare(a.Name, b.Name)) })
	return out
}

// Tagged finds the first use of a tag, or of one nested below it, in every note.
func (s *Store) Tagged(name string) []Hit {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Hit{}
	for id, n := range s.index.notes {
		for _, t := range n.Tags {
			if links.HasTag(t.Name, name) {
				out = append(out, Hit{ID: id, Path: s.index.paths[id], Excerpt: t.Excerpt, From: t.From})
				break
			}
		}
	}
	sortHits(out)
	return out
}

// Relocate returns the text of one note as it reads in another, with the same links.
func (s *Store) Relocate(text, from, to string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.index.links.Relocate(text, from, to)
}
func (s *Store) Links(id string) References {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := References{[]Hit{}, []Hit{}}
	for src := range s.index.inbound[id] {
		for _, r := range s.index.notes[src].refs {
			if r.ID == id && !r.Tag {
				out.Inbound = append(out.Inbound, Hit{ID: src, Path: s.index.paths[src], Excerpt: r.Excerpt, From: r.From})
			}
		}
	}
	sortHits(out.Inbound)
	for _, r := range s.index.notes[id].refs {
		if !r.Tag {
			out.Outbound = append(out.Outbound, Hit{ID: r.ID, Path: s.index.paths[r.ID], Excerpt: r.Excerpt, From: r.From})
		}
	}
	return out
}
func sortHits(hits []Hit) {
	slices.SortFunc(hits, func(a, b Hit) int {
		return cmp.Or(natural(a.Path, b.Path), strings.Compare(a.Path, b.Path), cmp.Compare(a.From, b.From))
	})
}
