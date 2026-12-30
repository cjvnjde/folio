package links

import (
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// Mark tells a block from the others of its note, so that the size that the owner gave it
// is found again: by the name of the file that it shows, or else by what it starts with,
// and by how many blocks above it have the same. The browser marks them in the same way,
// see web/src/editor/parts/blockMarks.ts. blockMarks.cases.json beside it tests both.
type Mark struct {
	File, Start *string
	Nth         int
}

// Blocks marks the blocks of a text, and finds a block by its mark. It counts in bytes.
type Blocks struct {
	Text   string
	Embeds []Embed
}

// Embed is a file that a text shows, by the name that is in its link.
type Embed struct {
	From, To int
	File     string
}

// A space is what JavaScript takes for one.
var embed = regexp.MustCompile(`!\[\[([^\[\]\n]+)\]\]|!\[[^\]\n]*\]\([\s\v\p{Z}\x{FEFF}]*(<[^>\n]*>|[^)\s\v\p{Z}\x{FEFF}]*)[^)\n]*\)`)

// NewBlocks needs a text with the line breaks of the browser, which are all "\n".
func NewBlocks(text string) *Blocks {
	b := &Blocks{Text: text}
	for _, at := range embed.FindAllStringSubmatchIndex(text, -1) {
		var target string
		if at[2] >= 0 {
			target, _, _ = strings.Cut(text[at[2]:at[3]], "|")
			target = strings.TrimSuffix(target, `\`)
		} else {
			target = text[at[4]:at[5]]
			target = decoded(strings.TrimSuffix(strings.TrimPrefix(target, "<"), ">"))
		}
		b.Embeds = append(b.Embeds, Embed{at[0], at[1], embedName(target)})
	}
	return b
}

func embedName(target string) string {
	name := target[strings.LastIndexByte(target, '/')+1:]
	if name == "" {
		name = target
	}
	if plain, err := url.PathUnescape(name); err == nil && utf8.ValidString(plain) {
		name = plain
	}
	return startOf(name)
}

// startOf is as much of a text as a mark has: 200 characters, as JavaScript counts them.
func startOf(text string) string {
	length := 0
	for i, r := range text {
		if length += utf16.RuneLen(r); length > 200 {
			return text[:i]
		}
	}
	return text
}

// At marks the block between two places.
func (b *Blocks) At(from, to int) Mark {
	var mark Mark
	if i := slices.IndexFunc(b.Embeds, func(e Embed) bool { return e.From == from }); i >= 0 {
		mark.File = &b.Embeds[i].File
	} else {
		mark.Start = new(startOf(b.Text[from:to]))
	}
	for _, at := range b.like(mark) {
		if at < from {
			mark.Nth++
		}
	}
	return mark
}

// Find tells where the block with a mark begins, and how many blocks above it have the
// same. Those are fewer than in the mark when it is the last one that is left.
func (b *Blocks) Find(mark Mark) (from, nth int, found bool) {
	if mark.Nth < 0 {
		return 0, 0, false
	}
	like := b.like(mark)
	if len(like) == 0 {
		return 0, 0, false
	}
	nth = min(mark.Nth, len(like)-1)
	return like[nth], nth, true
}

// like tells where all blocks begin that have the same file or start as a mark.
func (b *Blocks) like(mark Mark) (places []int) {
	if mark.File != nil {
		for _, e := range b.Embeds {
			if e.File == *mark.File {
				places = append(places, e.From)
			}
		}
		return places
	}
	if mark.Start == nil || *mark.Start == "" {
		return nil
	}
	for from := 0; ; {
		at := strings.Index(b.Text[from:], *mark.Start)
		if at < 0 {
			return places
		}
		places = append(places, from+at)
		from += at + len(*mark.Start)
	}
}
