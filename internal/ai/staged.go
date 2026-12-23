package ai

import (
	"path"
	"strings"

	"folio/internal/vault"
)

// A stagedTree is the vault as it will look after the planned changes so far.
// Moves name their source by the path it has before all of them, because that
// is what the model saw.
type stagedTree struct {
	entries map[string]vault.Entry // by path. A planned one has only a kind.
	paths   map[string]string      // from the path an entry has now to the planned one
	moved   map[string]bool        // by ID
}

func stage(tree []vault.Entry) *stagedTree {
	s := &stagedTree{entries: make(map[string]vault.Entry), paths: make(map[string]string), moved: make(map[string]bool)}
	for _, e := range tree {
		if !e.Deleted {
			s.entries[e.Path] = e
			s.paths[e.Path] = e.Path
		}
	}
	return s
}

func (s *stagedTree) create(to string, kind vault.Kind) bool {
	if !s.reserve(to, kind) {
		return false
	}
	s.entries[to] = vault.Entry{Kind: kind}
	return true
}

// move returns the entry as it is now. Nothing moves twice, and attachments
// stay where the notes that embed them expect them.
func (s *stagedTree) move(from, to string) (vault.Entry, bool) {
	source := s.paths[from]
	e := s.entries[source]
	if e.ID == "" || s.moved[e.ID] || e.Kind == vault.KindAsset || strings.HasPrefix(to, source+"/") || !s.reserve(to, e.Kind) {
		return vault.Entry{}, false
	}
	s.moved[e.ID] = true
	delete(s.entries, source)
	s.entries[to], s.paths[from] = e, to
	if e.Kind != vault.KindFolder {
		return e, true
	}
	for old, child := range s.entries {
		rest, inside := strings.CutPrefix(old, source+"/")
		if !inside {
			continue
		}
		next := to + "/" + rest
		if !vault.ValidPath(next) {
			return vault.Entry{}, false
		}
		delete(s.entries, old)
		s.entries[next] = child
		if child.ID != "" {
			s.paths[child.Path] = next
		}
	}
	return e, true
}

// reserve checks that a path is free and adds the folders above it.
func (s *stagedTree) reserve(to string, kind vault.Kind) bool {
	if !vault.ValidPath(to) || s.entries[to].Kind != "" || kind == vault.KindNote && !strings.EqualFold(path.Ext(to), ".md") {
		return false
	}
	for parent := path.Dir(to); parent != "."; parent = path.Dir(parent) {
		if e, exists := s.entries[parent]; exists {
			return e.Kind == vault.KindFolder
		}
		s.entries[parent] = vault.Entry{Kind: vault.KindFolder}
	}
	return true
}
