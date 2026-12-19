// Package links indexes local Markdown destinations by stable vault ID.
package links

import (
	"net/url"
	"path"
	"slices"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/yuin/goldmark/v2/text"
	"github.com/yuin/goldmark/v2/util"
)

type Reference struct {
	ID      string
	From    int // UTF-16 offset of the link or embed, not its definition
	Excerpt string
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

func decode(raw string, wiki bool) (string, bool) {
	slashes := strings.Count(raw, "/")
	if !wiki && strings.ContainsAny(raw, `\&`) {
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

func (idx *Index) lookup(input, source string, s span) (string, string) {
	if s.start == s.end {
		if s.start > 0 && s.start < len(input) && input[s.start] == '#' {
			return idx.exact[source], ""
		}
		return "", ""
	}
	name, ok := decode(input[s.start:s.end], s.wiki)
	if !ok {
		return "", ""
	}
	return idx.resolve(source, name, s.wiki), name
}

func Parse(text, source string, paths map[string]string) []Reference {
	return NewIndex(paths).Parse(text, source)
}

func (idx *Index) Parse(text, source string) []Reference {
	var refs []Reference
	var at, offset int
	links := sites(text)
	// Footnote bodies can occur before their first use in the source.
	slices.SortFunc(links, func(a, b site) int { return a.at - b.at })
	for _, s := range links {
		id, _ := idx.lookup(text, source, s.span)
		if id == "" {
			continue
		}
		for _, r := range text[at:s.at] {
			offset += utf16.RuneLen(r)
		}
		at = s.at
		refs = append(refs, Reference{id, offset, excerpt(text, at)})
	}
	return refs
}

func excerpt(text string, at int) string {
	left, right := at, at
	for i := 0; i < 40 && left > 0 && text[left-1] != '\n'; i++ {
		_, size := utf8.DecodeLastRuneInString(text[:left])
		left -= size
	}
	for i := 0; i < 96 && right < len(text) && text[right] != '\n'; i++ {
		_, size := utf8.DecodeRuneInString(text[right:])
		right += size
	}
	// A cached hit must not retain the entire source file.
	return strings.Clone(strings.TrimSpace(text[left:right]))
}
