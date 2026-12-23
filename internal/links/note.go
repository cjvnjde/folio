package links

import (
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/offset"
)

// Note is what a text links to and is tagged with. It says nothing about paths,
// so it stays true while files move.
type Note struct {
	Tags  []Tag
	links []link
}

type link struct {
	target
	from    int
	excerpt string
	tag     bool
}

// Read finds the links and tags of a note.
func Read(text string) Note {
	d := read(text)
	return Note{d.tags(), d.links()}
}

func (d document) links() []link {
	var out []link
	var at, from int
	sites := d.sites()
	// Footnote bodies can occur before their first use in the source.
	slices.SortFunc(sites, func(a, b site) int { return a.at - b.at })
	for _, s := range sites {
		t := s.target(d.text)
		if t == (target{}) {
			continue
		}
		from += offset.UTF16(d.text[at:s.at])
		at = s.at
		t.name = strings.Clone(t.name)
		out = append(out, link{t, from, excerpt(d.text, at), s.html})
	}
	return out
}

// References are the links of a note that lead somewhere, in the order of the
// text. Source is the path of the note.
func (idx *Index) References(n Note, source string) []Reference {
	var out []Reference
	for _, l := range n.links {
		if id := idx.lookup(source, l.target); id != "" {
			out = append(out, Reference{id, l.from, l.excerpt, l.tag})
		}
	}
	return out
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
