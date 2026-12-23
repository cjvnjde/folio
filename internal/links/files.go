package links

import "slices"

// Files lists the files that a text refers to, each of them once.
func (idx *Index) Files(text, source string) []string {
	var out []string
	d := read(text)
	d.code = true
	for _, s := range d.sites() {
		if id := idx.lookup(source, s.target(text)); id != "" && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}
