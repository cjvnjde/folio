package links

import "slices"

// Files lists the files that a text refers to, each of them once.
func (idx *Index) Files(text, source string) []string {
	var out []string
	for _, l := range idx.Links(text, source) {
		if !slices.Contains(out, l.ID) {
			out = append(out, l.ID)
		}
	}
	return out
}

// Link is one to a file, with its address as the text has it.
type Link struct{ ID, Text string }

// Links lists the links of a text to files, each address once.
func (idx *Index) Links(text, source string) []Link {
	var out []Link
	d := read(text)
	d.code = true
	for _, s := range d.sites() {
		l := Link{idx.lookup(source, s.target(text)), text[s.start:s.end]}
		if l.ID != "" && !slices.Contains(out, l) {
			out = append(out, l)
		}
	}
	return out
}
