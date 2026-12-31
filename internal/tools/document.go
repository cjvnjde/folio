package tools

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/offset"
)

// xlsxArgs are optional spreadsheet selectors for read_asset.
type xlsxArgs struct {
	Sheet    string `json:"sheet,omitempty" jsonschema:"XLSX: sheet name or 1-based index"`
	Range    string `json:"range,omitempty" jsonschema:"XLSX: A1 range, e.g. A1:F50"`
	Formulas bool   `json:"formulas,omitempty" jsonschema:"XLSX: include cell formulas"`
}

func (x xlsxArgs) any() bool {
	return x.Sheet != "" || x.Range != "" || x.Formulas
}

// docView is a structured document (DOCX, XLSX, PPTX, EPUB, IPYNB) prepared for
// chunked reading, section jumping, in-document search, and quote verification.
type docView struct {
	format document.Format
	title  string
	unit   string
	sheets []string
	text   string
	starts []int
	labels []string
}

func viewOf(doc document.Document) docView {
	text, starts := doc.Joined()
	labels := make([]string, len(doc.Sections))
	for i, s := range doc.Sections {
		labels[i] = s.Label
	}
	return docView{
		format: doc.Format,
		title:  offset.Left(doc.Title, 300),
		unit:   doc.Unit,
		sheets: doc.Sheets,
		text:   text,
		starts: starts,
		labels: labels,
	}
}

func readDocument(ctx context.Context, name string, data []byte) (docView, error) {
	doc, err := document.Read(ctx, name, data)
	if err != nil {
		return docView{}, problemOfDoc(err)
	}
	return viewOf(doc), nil
}

func readDocumentFormat(ctx context.Context, format document.Format, data []byte) (docView, error) {
	doc, err := document.ReadFormat(ctx, format, data)
	if err != nil {
		return docView{}, problemOfDoc(err)
	}
	return viewOf(doc), nil
}

func readXLSXDocument(ctx context.Context, data []byte, in xlsxArgs) (docView, error) {
	doc, err := document.ReadXLSX(ctx, data, document.XLSXOptions{
		Sheet:    in.Sheet,
		Range:    in.Range,
		Formulas: in.Formulas,
	})
	if err != nil {
		return docView{}, problemOfDoc(err)
	}
	return viewOf(doc), nil
}

func problemOfDoc(err error) error {
	switch {
	case errors.Is(err, document.ErrLocked):
		return problem("unsupported", "This document needs a password, so it can't be read.")
	case errors.Is(err, document.ErrTooLarge):
		return problem("too_large", "This document is too large to read.")
	case errors.Is(err, document.ErrBroken):
		return problem("unsupported", "This document is damaged, so it can't be read.")
	case errors.Is(err, document.ErrNoSheet), errors.Is(err, document.ErrBadRange):
		return problem("invalid_arguments", err.Error())
	case errors.Is(err, document.ErrUnsupported):
		return problem("unsupported", "This document format is not supported.")
	}
	return err
}

func (v docView) addMeta(out Fields) {
	if v.title != "" {
		out["title"] = v.title
	}
	switch v.unit {
	case "slide":
		out["slides"] = len(v.starts)
	case "chapter":
		out["chapters"] = len(v.starts)
	case "sheet":
		out["sheets"] = v.sheets
	case "cell":
		out["cells"] = len(v.starts)
	}
}

// part adds a chunk or search results of a structured document to out.
func (v docView) part(c *Call, in pdfArgs, at int, out Fields) error {
	if len(in.Show) > 0 {
		return problem("invalid_arguments", "show only works for PDFs.")
	}
	if in.Page != 0 {
		if v.unit == "" {
			return problem("invalid_arguments", "This document has no fixed pages. Use offset or find instead.")
		}
		if in.Page < 1 || in.Page > len(v.starts) {
			return problem("invalid_arguments", fmt.Sprintf("This document has %d %ss.", len(v.starts), v.unit))
		}
		at = max(at, v.starts[in.Page-1])
	}
	if !between(v.text, at) {
		return problem("invalid_offset", "Pass nextOffset unchanged.")
	}
	if in.Find != "" {
		return v.search(in.Find, at, out)
	}
	text := offset.Left(v.text[at:], max(c.Limits.Page, pdfPart))
	if at += len(text); at < len(v.text) {
		out["nextOffset"] = at
	}
	v.addMeta(out)
	out["text"] = text
	return nil
}

// docPlace is one match returned by find inside a structured document.
type docPlace struct {
	Page   int    `json:"page,omitzero"`
	Label  string `json:"label,omitempty"`
	Offset int    `json:"offset"`
	Text   string `json:"text"`
}

// search adds the places with some words to an answer, from an offset on. Where no passage has
// them in this order, it is the passages that have all of them, and then the slides, chapters,
// sheets or cells.
func (v docView) search(find string, at int, out Fields) error {
	words := strings.Fields(links.Fold(find))
	if len(words) == 0 || len(find) > 256 {
		return problem("invalid_query", "Use 1 to 256 bytes for find.")
	}
	v.addMeta(out)
	passages := v.passages(at)
	longest := slices.MaxFunc(words, func(a, b string) int { return len(a) - len(b) })
	hasAll := func(text string) bool {
		return !slices.ContainsFunc(words, func(word string) bool { return !strings.Contains(text, word) })
	}
	found, next := v.places(passages, func(_ passage, text string) []int { return allOf(text, strings.Join(words, " ")) })
	if len(found) == 0 {
		found, next = v.places(passages, func(_ passage, text string) []int {
			if !hasAll(text) {
				return nil
			}
			return allOf(text, longest)
		})
	}
	if len(found) == 0 && v.unit != "" {
		sections := map[int]bool{}
		found, next = v.places(passages, func(p passage, text string) []int {
			has, ok := sections[p.page]
			if !ok {
				has = hasAll(links.Fold(v.text[p.from:p.to]))
				sections[p.page] = has
			}
			if !has {
				return nil
			}
			return allOf(text, longest)
		})
	}
	out["found"] = found
	if next > 0 {
		out["nextOffset"] = next
	}
	return nil
}

// A passage is what a search looks at as one: a short slide, chapter, sheet or cell, else a
// paragraph, or a line of a long one such as the row of a table.
type passage struct {
	page       int // the slide, chapter, sheet or cell, counted from 1
	label      string
	start, end int
	from, to   int // of the slide, chapter, sheet or cell without its mark, or of the document
}

// passageBytes is how long a passage can be. What starts in a longer line is found up to
// passageOver bytes behind the end of its part, which is as much as somebody can search for.
const passageBytes, passageOver = 4 << 10, 256

// passages are those of the document from an offset on.
func (v docView) passages(at int) (found []passage) {
	add := func(p passage) {
		if p.start >= at && strings.TrimSpace(v.text[p.start:p.end]) != "" {
			found = append(found, p)
		}
	}
	split := func(p passage) {
		heading := ""
		start := p.from
		for paragraph := range strings.SplitAfterSeq(v.text[p.from:p.to], "\n\n") {
			if text := strings.TrimSpace(paragraph); v.unit == "" {
				if strings.HasPrefix(text, "#") {
					line, _, _ := strings.Cut(text, "\n")
					heading = strings.TrimSpace(strings.TrimLeft(line, "# "))
				}
				p.label = heading
			}
			if len(paragraph) <= passageBytes {
				p.start, p.end = start, start+len(paragraph)
				add(p)
				start = p.end
				continue
			}
			for line := range strings.SplitAfterSeq(paragraph, "\n") {
				for len(line) > 0 {
					part := cmp.Or(offset.Left(line, passageBytes), line)
					if space := strings.LastIndexByte(part, ' '); len(part) < len(line) && space > 0 {
						part = part[:space+1]
					}
					p.start, p.end = start, start+len(part)
					add(p)
					start, line = p.end, line[len(part):]
				}
			}
		}
	}
	if v.unit == "" {
		split(passage{to: len(v.text)})
		return found
	}
	for i, start := range v.starts {
		p := passage{page: i + 1, label: v.labels[i], start: start, end: len(v.text)}
		if i+1 < len(v.starts) {
			p.end = v.starts[i+1]
		}
		p.from, p.to = start, p.end
		if mark, _, ok := strings.Cut(v.text[start:p.end], "\n"); ok {
			p.from += len(mark) + 1
		}
		if p.to-p.from <= passageBytes {
			add(p)
		} else {
			split(p)
		}
	}
	return found
}

// places are those that find returns for the passages in small letters, and the offset to go
// on at.
func (v docView) places(passages []passage, find func(p passage, text string) []int) (found []docPlace, next int) {
	found = []docPlace{}
	flat := func(from, to int) string { return strings.Join(strings.Fields(v.text[from:to]), " ") }
	for _, p := range passages {
		from, over := max(p.start, p.from), p.end
		text := flat(from, over)
		size := len(text)
		if over < p.to && v.text[over-1] != '\n' {
			over += len(offset.Left(v.text[over:p.to], passageOver))
			text = flat(from, over)
		}
		at := find(p, links.Fold(text))
		at = slices.DeleteFunc(at[:min(len(at), placesOnPage)], func(at int) bool { return over > p.end && at >= size })
		if len(at) == 0 {
			continue
		}
		if len(found) >= maxPlaces {
			return found, p.start
		}
		for _, at := range at {
			place := docPlace{Page: p.page, Label: p.label, Offset: p.start}
			if len(text) >= placeBytes {
				// Small letters can have another length, so this is only near the place.
				begin := len(offset.Left(text, max(0, at-placeBytes/2)))
				place.Text = offset.Left(text[begin:], placeBytes)
			} else {
				// A heading or a row says more with what is around it.
				begin := from - len(offset.Right(v.text[p.from:from], (placeBytes-len(text))/2))
				place.Text = offset.Left(flat(begin, begin+len(offset.Left(v.text[begin:p.to], placeBytes*2))), placeBytes)
			}
			found = append(found, place)
		}
	}
	return found, 0
}

// TextOfDocument returns the extracted Markdown text of a structured document as read_asset
// returns it, and where each slide, chapter, sheet or cell of it begins.
func TextOfDocument(ctx context.Context, name string, data []byte) (text string, starts []int, err error) {
	v, err := readDocument(ctx, name, data)
	return v.text, v.starts, err
}

// QuotedInDocument verifies whether a quote appears in a structured document attachment.
func QuotedInDocument(ctx context.Context, name string, data []byte, quote string) (Quoted, error) {
	v, err := readDocument(ctx, name, data)
	if err != nil {
		return Quoted{}, err
	}
	found := Says(v.text, quote) || (v.title != "" && Says(v.title, quote))
	if !found && v.format == document.FormatXLSX {
		if wf, err := readXLSXDocument(ctx, data, xlsxArgs{Formulas: true}); err == nil {
			found = Says(wf.text, quote)
		}
	}
	return Quoted{Title: v.title, Found: found}, nil
}
