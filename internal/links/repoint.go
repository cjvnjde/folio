package links

import "maps"

// Repoint makes the links of a text lead to another file, and leaves all else in it
// as it is written. Nothing in the text may lead there yet. Source is the path of
// the note.
func (idx *Index) Repoint(text, source, from, to string) string {
	// It is as if the two files had changed places.
	paths := maps.Clone(idx.paths)
	paths[from], paths[to] = paths[to], paths[from]
	return idx.Rewrite(text, source, source, NewIndex(paths))
}
