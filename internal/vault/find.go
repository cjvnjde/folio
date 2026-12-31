package vault

import (
	"context"
	"slices"
	"strings"
)

// Find is the search for programs: the assistant and MCP clients. It finds the
// notes, files and folders with all words of the query in their text or path,
// best match first. Among equal ones those with a word in their text come first.
// A tag keeps only the notes that have it.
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
	hits := []Hit{}
	entries, _ := s.Tree()
	entries = slices.DeleteFunc(entries, func(e Entry) bool { return e.Deleted || !nested(e.Path, folder) })
	if query == "" {
		for _, e := range entries {
			hits = append(hits, pathHit(e))
		}
		return hits
	}
	q := compileWords(query)
	if q == nil {
		return hits
	}
	ranked := s.search(ctx, q, folder, func(p string) string { return p })
	if ctx.Err() != nil {
		return nil
	}
	found := map[string]bool{}
	for _, hits := range ranked {
		for _, h := range hits {
			found[h.ID] = true
		}
	}
	for _, e := range entries {
		if found[e.ID] {
			continue
		}
		if rank, _, _, ok := q.match(e.Path, "", searchable{}); ok {
			ranked[rank] = append(ranked[rank], pathHit(e))
		}
	}
	for _, part := range ranked {
		hits = append(hits, part...)
	}
	if tag == "" {
		if hybrid := s.hybridSearcher(); hybrid != nil {
			hits = hybrid(ctx, query, folder, hits)
		}
	}
	if tag != "" {
		hits = slices.DeleteFunc(hits, func(h Hit) bool { return !tagged[h.ID] })
	}
	return hits
}

func pathHit(e Entry) Hit {
	return Hit{ID: e.ID, Path: e.Path, Excerpt: e.Path}
}
