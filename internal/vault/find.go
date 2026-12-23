package vault

import (
	"context"
	"slices"
	"strings"
)

// Find is the search for programs: the assistant and MCP clients. It returns
// the notes with the query in their text, best match first, then the files and
// folders with it in their path. A tag keeps only the notes that have it.
//
// Without a query it lists the notes with the tag, or everything in the folder.
func (s *Store) Find(ctx context.Context, query, folder, tag string) []Hit {
	query = strings.TrimSpace(query)
	folder = strings.Trim(folder, "/")
	tag = strings.TrimPrefix(strings.TrimSpace(tag), "#")
	tagged := map[string]bool{}
	if tag != "" {
		hits := slices.DeleteFunc(s.Tagged(tag), func(h Hit) bool { return !nested(h.Path, folder) })
		if query == "" {
			return hits
		}
		for _, h := range hits {
			tagged[h.ID] = true
		}
	}
	hits := s.SearchContext(ctx, query, folder)
	found := make(map[string]bool, len(hits))
	for _, h := range hits {
		found[h.ID] = true
	}
	entries, _ := s.Tree()
	lower := strings.ToLower(query)
	for _, e := range entries {
		if !e.Deleted && !found[e.ID] && nested(e.Path, folder) && strings.Contains(strings.ToLower(e.Path), lower) {
			hits = append(hits, Hit{ID: e.ID, Path: e.Path, Excerpt: e.Path})
		}
	}
	if tag != "" {
		hits = slices.DeleteFunc(hits, func(h Hit) bool { return !tagged[h.ID] })
	}
	return hits
}
