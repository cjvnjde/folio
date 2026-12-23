package links

import (
	"html"
	"regexp"
	"slices"
)

// htmlTarget finds what the pictures and links in HTML lead to.
var htmlTarget = regexp.MustCompile(`(?i)<(?:img\b[^>]*?\ssrc|a\b[^>]*?\shref)\s*=\s*(?:"([^"]*)"|'([^']*)')`)

// Files lists the files that a text refers to, each of them once. It also finds
// what is in HTML. References leaves that out, because moves don't rewrite it.
func (idx *Index) Files(text, source string) []string {
	var out []string
	add := func(id string) {
		if id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	d := read(text)
	d.html = true
	for _, s := range d.sites() {
		add(idx.lookup(source, s.target(text)))
	}
	for _, tag := range htmlTarget.FindAllStringSubmatch(text, -1) {
		raw := html.UnescapeString(tag[1] + tag[2])
		name, ok := decode(raw[:pathEnd([]byte(raw), false)], false)
		if ok && name != "" {
			add(idx.resolve(source, name, false))
		}
	}
	return out
}
