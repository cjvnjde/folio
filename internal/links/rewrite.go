package links

import (
	"html"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
)

// Rewrite changes the links of a text after files moved. Before and after are
// the paths then and now. The text itself can have moved too.
func (before *Index) Rewrite(text, oldSource, newSource string, after *Index) string {
	links := read(text).sites()
	// Edits are ordered by destination, not use. This also groups all uses
	// of the same reference definition into a single replacement.
	slices.SortFunc(links, func(a, b site) int { return a.start - b.start })
	var out strings.Builder
	last := 0
	for i, s := range links {
		if s.start == s.end || i > 0 && links[i-1].start == s.start {
			continue
		}
		target := s.target(text)
		id, old := before.lookup(oldSource, target), target.name
		_, exists := after.paths[id]
		if id == "" || !exists {
			continue
		}
		if after.resolve(newSource, old, s.wiki) == id {
			continue // e.g. a relative link within a moved subtree
		}
		hideExt := path.Base(old)+".md" == path.Base(before.paths[id])
		name := after.spelling(newSource, id, old, s.wiki, hideExt)
		if name == "" {
			continue
		}
		if last == 0 {
			out.Grow(len(text))
		}
		out.WriteString(text[last:s.start])
		value := s.encode(text[s.start:s.end], old, name)
		if s.property {
			value = strings.NewReplacer("'", "%27", "\"", "%22").Replace(value)
		}
		out.WriteString(value)
		last = s.end
	}
	if last == 0 {
		return text
	}
	out.WriteString(text[last:])
	return out.String()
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
	if idx.exact[full] == id {
		return "/" + full
	}
	return ""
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
	for _, r := range name {
		switch {
		case r == '/':
			b.WriteRune(r)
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

var imageSource = regexp.MustCompile(`(?i)(<img\b[^>]*?\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')`)

// Relocate keeps the links of a text working when it is copied to another note.
func (idx *Index) Relocate(text, from, to string) string {
	if path.Dir(from) == path.Dir(to) {
		return text
	}
	text = idx.Rewrite(text, from, to, idx)
	return imageSource.ReplaceAllStringFunc(text, func(tag string) string {
		part := imageSource.FindStringSubmatch(tag)
		name, ok := decode(html.UnescapeString(part[2]+part[3]), false)
		if id := idx.resolve(from, name, false); ok && id != "" && !strings.HasPrefix(name, "/") {
			return part[1] + `"` + address(to, idx.paths[id]) + `"`
		}
		return tag
	})
}
