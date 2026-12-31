package tools

import (
	"strings"

	"folio/internal/links"
	"folio/internal/offset"
)

// docHeading maps a Markdown heading to its 1-based line range and UTF-16 offset.
type docHeading struct {
	level     int
	text      string
	fromUTF16 int
	line      int // 1-based line number of its first line
	endLine   int // 1-based last line of section
}

// docHeadings are the headings of a note, with their lines.
func docHeadings(text string) []docHeading {
	raw := links.Headings(text)
	if len(raw) == 0 {
		return nil
	}
	out := make([]docHeading, len(raw))
	prevByte, prevUTF16, prevLine := 0, 0, 1
	for i, h := range raw {
		var titleByte int
		if h.From >= prevUTF16 {
			rel, ok := offset.Bytes(text[prevByte:], h.From-prevUTF16)
			if !ok {
				rel, _ = offset.Bytes(text, h.From)
				titleByte = rel
				prevLine = 1 + strings.Count(text[:titleByte], "\n")
			} else {
				titleByte = prevByte + rel
				prevLine += strings.Count(text[prevByte:titleByte], "\n")
			}
		} else {
			titleByte, _ = offset.Bytes(text, h.From)
			prevLine = 1 + strings.Count(text[:titleByte], "\n")
		}
		prevByte, prevUTF16 = titleByte, h.From
		out[i] = docHeading{
			level:     h.Level,
			text:      h.Text,
			fromUTF16: h.From,
			line:      prevLine,
		}
	}
	totalLines := 1 + strings.Count(strings.TrimSuffix(text, "\n"), "\n")
	if text == "" {
		totalLines = 0
	}
	for i := range out {
		endLine := totalLines
		for j := i + 1; j < len(out); j++ {
			if out[j].level <= out[i].level {
				endLine = max(out[i].line, out[j].line-1)
				break
			}
		}
		out[i].endLine = endLine
	}
	return out
}
