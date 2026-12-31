package tools

import (
	"regexp"
	"strings"

	"folio/internal/links"
	"folio/internal/offset"
)

var setextUnderline = regexp.MustCompile(`^ {0,3}(?:=+|-+)[ \t]*$`)

// docHeading maps a Markdown heading to its 1-based line range and UTF-16 offset.
type docHeading struct {
	level        int
	text         string
	fromUTF16    int
	line         int // 1-based line number of headingStart
	endLine      int // 1-based last line of section
	headingStart int // byte offset of first byte of heading line
	headingEnd   int // byte offset right before heading's line break
}

// docHeadings computes exact byte and line spans for every heading in note.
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

		hStart := strings.LastIndexByte(text[:titleByte], '\n') + 1
		hEnd := lineEndAt(text, titleByte)
		// Setext headings span the title line(s) plus the underline line.
		if !headingLine.MatchString(text[hStart:hEnd]) {
			pos := hEnd
			for pos < len(text) {
				nextStart := pos + 1
				if strings.HasPrefix(text[pos:], "\r\n") {
					nextStart = pos + 2
				}
				if nextStart > len(text) {
					break
				}
				nextEnd := lineEndAt(text, nextStart)
				if setextUnderline.MatchString(text[nextStart:nextEnd]) {
					hEnd = nextEnd
					break
				}
				pos = nextEnd
			}
		}
		out[i] = docHeading{
			level:        h.Level,
			text:         h.Text,
			fromUTF16:    h.From,
			line:         prevLine,
			headingStart: hStart,
			headingEnd:   hEnd,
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

func lineEndAt(text string, at int) int {
	if nl := strings.IndexByte(text[at:], '\n'); nl >= 0 {
		end := at + nl
		if end > at && text[end-1] == '\r' {
			end--
		}
		return end
	}
	return len(text)
}
