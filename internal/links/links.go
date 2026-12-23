// Package links indexes local Markdown destinations by stable vault ID.
package links

import (
	"github.com/yuin/goldmark/v2/text"
	"github.com/yuin/goldmark/v2/util"
	"html"
	"net/url"
	"path"
	"strings"
)

// Reference is a link that leads to a file of the vault.
type Reference struct {
	ID      string
	From    int // UTF-16 offset of the link or embed, not its definition
	Excerpt string
	Tag     bool // a path in an HTML tag, which follows moves but isn't listed as a link
}

// Index reuses the same path snapshot for a whole vault scan or move batch.
// Callers supply active file paths (not folders) and keep the map immutable.
type Index struct {
	paths        map[string]string
	exact, names map[string]string
}

func NewIndex(paths map[string]string) *Index {
	idx := &Index{paths, make(map[string]string, len(paths)), make(map[string]string, len(paths))}
	for id, p := range paths {
		insert(idx.exact, p, id)
		insert(idx.names, path.Base(p), id)
	}
	return idx
}

func insert(m map[string]string, key, id string) {
	if _, exists := m[key]; exists {
		id = "" // ambiguous, distinct from an absent key
	}
	m[key] = id
}

func find(m map[string]string, name string) (string, bool) {
	if id, ok := m[name]; ok {
		return id, true
	}
	id, ok := m[name+".md"]
	return id, ok
}

func relative(name string) bool {
	return strings.HasPrefix(name, "./") || strings.HasPrefix(name, "../")
}

func (idx *Index) resolve(source, name string, wiki bool) string {
	short := wiki && !strings.Contains(name, "/")
	var p string
	if strings.HasPrefix(name, "/") || wiki && !relative(name) {
		p = path.Clean(strings.TrimPrefix(name, "/"))
	} else {
		p = path.Join(path.Dir(source), name)
	}
	if relative(p) || p == ".." || p == "." {
		return ""
	}
	if id, ok := find(idx.exact, p); ok || !short {
		return id
	}
	if id, ok := find(idx.exact, path.Join(path.Dir(source), name)); ok {
		return id
	}
	id, _ := find(idx.names, name)
	return id
}

var markdownDecoder = text.NewDecoder()

func (s span) decode(raw string) (string, bool) {
	slashes := strings.Count(raw, "/")
	if s.html {
		raw = html.UnescapeString(raw)
	} else if !s.wiki && strings.ContainsAny(raw, `\&`) {
		raw = util.BytesToReadOnlyString(markdownDecoder.Decode(util.StringToReadOnlyBytes(raw)))
	}
	name, err := url.PathUnescape(raw)
	if err != nil || strings.Count(name, "/") != slashes ||
		strings.HasPrefix(name, "//") || strings.ContainsAny(name, "\\\x00\r\n") {
		return "", false
	}
	first, _, _ := strings.Cut(name, "/")
	return name, !strings.Contains(first, ":")
}

// target is the file that a link names, as it is written. The zero value leads
// nowhere, and self stands for the note with the link.
type target struct {
	name       string
	wiki, self bool
}

func (s span) target(text string) target {
	if s.start == s.end {
		return target{self: s.start > 0 && s.start < len(text) && text[s.start] == '#'}
	}
	name, ok := s.decode(text[s.start:s.end])
	if !ok {
		return target{}
	}
	return target{name: name, wiki: s.wiki}
}

func (idx *Index) lookup(source string, t target) string {
	switch {
	case t.self:
		return idx.exact[source]
	case t.name == "":
		return ""
	}
	return idx.resolve(source, t.name, t.wiki)
}
