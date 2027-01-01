package links

import (
	"cmp"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Change is a link of a text that has to be another one: Text goes to the place of the
// bytes From to To.
type Change struct {
	From, To int
	Text     string
}

// Rewrite changes the links of a text after files moved. Before and after are
// the paths then and now. The text itself can have moved too.
func (before *Index) Rewrite(text, oldSource, newSource string, after *Index) string {
	return Apply(text, before.Changes(text, oldSource, newSource, after))
}

// Apply makes the changes that Changes found in a text.
func Apply(text string, changes []Change) string {
	if len(changes) == 0 {
		return text
	}
	var out strings.Builder
	out.Grow(len(text))
	last := 0
	for _, c := range changes {
		out.WriteString(text[last:c.From])
		out.WriteString(c.Text)
		last = c.To
	}
	out.WriteString(text[last:])
	return out.String()
}

// Renamed is what a name has to be after files moved, so that Named still finds the same one.
func (before *Index) Renamed(name, oldSource, newSource string, after *Index) string {
	return cmp.Or(before.renamed(before.Named(oldSource, name), name, newSource, true, after), name)
}

// renamed is the new name of a file in a link, or empty when it can stay as it is.
func (before *Index) renamed(id, old, newSource string, wiki bool, after *Index) string {
	_, exists := after.paths[id]
	if id == "" || !exists {
		return ""
	}
	if after.resolve(newSource, old, wiki) == id {
		return "" // e.g. a relative link within a moved subtree
	}
	hideExt := Form(path.Base(old)+".md") == Form(path.Base(before.paths[id]))
	name := after.spelling(newSource, id, old, wiki, hideExt)
	if name == "" {
		return ""
	}
	if kept := keep(old, name); after.resolve(newSource, kept, wiki) == id {
		name = kept
	}
	return name
}

// Changes lists what Rewrite changes, in the order of the text.
func (before *Index) Changes(text, oldSource, newSource string, after *Index) []Change {
	links := read(text).sites()
	// Edits are ordered by destination, not use. This also groups all uses
	// of the same reference definition into a single replacement.
	slices.SortFunc(links, func(a, b site) int { return a.start - b.start })
	var out []Change
	for i, s := range links {
		if s.start == s.end || i > 0 && links[i-1].start == s.start {
			continue
		}
		target := s.target(text)
		old := target.name
		name := before.renamed(before.lookup(oldSource, target), old, newSource, s.wiki, after)
		if name == "" {
			continue
		}
		value := s.encode(text[s.start:s.end], old, name)
		if s.property {
			value = strings.NewReplacer("'", "%27", "\"", "%22").Replace(value)
		}
		if value != text[s.start:s.end] {
			out = append(out, Change{s.start, s.end, value})
		}
	}
	return out
}

// Keep the original spelling style where it still selects this exact ID.
// In particular a previously unique short name may now shadow a sibling.
func (idx *Index) spelling(source, id, old string, wiki, hideExt bool) string {
	full := idx.paths[id]
	name := full
	if hideExt {
		name = strings.TrimSuffix(name, ".md")
	}
	if !strings.HasPrefix(old, "/") && (!wiki || relative(old)) {
		rel, err := filepath.Rel(path.Dir(source), name)
		if err == nil {
			name = filepath.ToSlash(rel)
			if !relative(name) && (wiki || strings.HasPrefix(old, "./") || strings.Contains(name, ":")) {
				name = "./" + name
			}
		}
	} else if strings.HasPrefix(old, "/") || strings.Contains(name, ":") {
		name = "/" + name
	} else if !strings.Contains(old, "/") && idx.resolve(source, path.Base(name), wiki) == id {
		return path.Base(name)
	}
	if idx.resolve(source, name, wiki) == id {
		return name
	}
	if idx.exact.paths[full] == id {
		return "/" + full
	}
	return ""
}

// keep writes the folders and the name that stay the same as the link has them, when
// only their Form is the same.
func keep(old, name string) string {
	was, now := strings.Split(old, "/"), strings.Split(name, "/")
	n := min(len(was), len(now))
	for i := 0; i < n && Form(was[i]) == Form(now[i]); i++ {
		now[i] = was[i]
	}
	for i := 1; i <= n && Form(was[len(was)-i]) == Form(now[len(now)-i]); i++ {
		now[len(now)-i] = was[len(was)-i]
	}
	return strings.Join(now, "/")
}

// Markdown reads "&amp;" in a destination as "&", also when a file is called that.
var entity = regexp.MustCompile(`^&#?[0-9A-Za-z]+;`)

func startsWithSpace(name string) bool {
	r, _ := utf8.DecodeRuneInString(name)
	return unicode.IsSpace(r)
}

// Reuse the original bytes of unchanged path components (including escapes
// and percent-encoding case). Fragments, queries and aliases lie outside span.
func (s span) encode(raw, old, name string) string {
	encoded := strings.Contains(raw, "%")
	escaped := strings.ContainsAny(raw, `\`)
	prefix, suffix := 0, len(raw)
	for {
		a, tail, ok := strings.Cut(old, "/")
		b, next, more := strings.Cut(name, "/")
		if !ok || !more || a != b {
			break
		}
		prefix += strings.IndexByte(raw[prefix:], '/') + 1
		old, name = tail, next
	}
	for {
		i, j := strings.LastIndexByte(old, '/'), strings.LastIndexByte(name, '/')
		if old[i+1:] != name[j+1:] {
			break
		}
		if j < 0 && prefix == 0 && s.wiki && startsWithSpace(name) {
			break // the space is at the start of the link now, and has to be encoded
		}
		k := strings.LastIndexByte(raw[:suffix], '/')
		if i < 0 || j < 0 {
			suffix, name = k+1, name[:j+1]
			break
		}
		suffix, old, name = k, old[:i], name[:j]
	}
	var b strings.Builder
	b.Grow(prefix + len(name) + len(raw) - suffix)
	b.WriteString(raw[:prefix])
	for i, r := range name {
		first, last := prefix+i == 0, suffix == len(raw) && i+utf8.RuneLen(r) == len(name)
		switch {
		case r == '/':
			b.WriteRune(r)
		case s.html && r == '&':
			b.WriteString("&amp;")
		case !s.wiki && r == '&' && entity.MatchString(name[i:]):
			b.WriteString("%26") // PathEscape leaves it
		case !s.wiki && r == '$':
			b.WriteString("%24") // could be the end of an equation
		case s.bare && r == '=':
			b.WriteString("%3D") // PathEscape leaves it
		case s.bare && r == '`':
			b.WriteString("%60")
		case s.wiki && unicode.IsSpace(r) && (first || last):
			b.WriteString(url.PathEscape(string(r))) // would not count as a part of the name
		case !s.wiki && escaped && (r == '(' || r == ')'):
			b.WriteByte('\\')
			b.WriteRune(r)
		case encoded || strings.ContainsRune("#?%[]|<>\r\n\t", r) || !s.wiki && !s.angle && strings.ContainsRune(" ()\"'", r):
			b.WriteString(url.PathEscape(string(r)))
		default:
			b.WriteRune(r)
		}
	}
	b.WriteString(raw[suffix:])
	return b.String()
}

// Relocate keeps the links of a text working when it is copied to another note.
func (idx *Index) Relocate(text, from, to string) string {
	if path.Dir(from) == path.Dir(to) {
		return text
	}
	return idx.Rewrite(text, from, to, idx)
}
