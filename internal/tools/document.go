package tools

import (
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
	if in.Find != "" {
		return v.search(in, out)
	}
	if !between(v.text, at) {
		return problem("invalid_offset", "Pass nextOffset unchanged.")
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

func (v docView) search(in pdfArgs, out Fields) error {
	words := strings.Fields(links.Fold(in.Find))
	if len(words) == 0 || len(in.Find) > 256 {
		return problem("invalid_query", "Use 1 to 256 bytes for find.")
	}
	v.addMeta(out)
	if v.unit == "" {
		found := v.searchContinuous(words)
		out["found"] = found
		return nil
	}
	first := max(in.Page, 1)
	found, next := v.sectionPlaces(first, func(body string) []int { return allOf(body, strings.Join(words, " ")) })
	if len(found) == 0 {
		found, next = v.sectionPlaces(first, func(body string) []int {
			for _, word := range words {
				if !strings.Contains(body, word) {
					return nil
				}
			}
			return allOf(body, slices.MaxFunc(words, func(a, b string) int { return len(a) - len(b) }))
		})
	}
	out["found"] = found
	if next > 0 {
		out["nextPage"] = next
	}
	return nil
}

func (v docView) section(i int) string {
	if i+1 < len(v.starts) {
		return v.text[v.starts[i]:v.starts[i+1]]
	}
	return v.text[v.starts[i]:]
}

func (v docView) sectionPlaces(first int, find func(body string) []int) (found []docPlace, next int) {
	found = []docPlace{}
	for i := first - 1; i < len(v.starts); i++ {
		if len(found) >= maxPlaces {
			return found, i + 1
		}
		sec := v.section(i)
		_, body, hasHeader := strings.Cut(sec, "\n")
		if !hasHeader {
			body = sec
		}
		flat := strings.Join(strings.Fields(body), " ")
		at := find(links.Fold(flat))
		for _, pos := range at[:min(len(at), placesOnPage)] {
			from := len(offset.Left(flat, max(0, pos-placeBytes/2)))
			found = append(found, docPlace{
				Page:   i + 1,
				Label:  v.labels[i],
				Offset: v.starts[i],
				Text:   offset.Left(flat[from:], placeBytes),
			})
		}
	}
	return found, 0
}

// searchContinuous searches across a continuous document (e.g. DOCX), returning
// ~320-byte snippets spanning surrounding paragraphs and exact byte offsets usable with read_asset.
func (v docView) searchContinuous(words []string) []docPlace {
	type chunk struct {
		start   int
		end     int
		heading string
		text    string
	}
	var chunks []chunk
	curHeading := ""
	pos := 0
	for para := range strings.SplitAfterSeq(v.text, "\n\n") {
		trimmed := strings.TrimSpace(para)
		if trimmed != "" {
			if strings.HasPrefix(trimmed, "#") {
				firstLine, _, _ := strings.Cut(trimmed, "\n")
				curHeading = strings.TrimSpace(strings.TrimLeft(firstLine, "# "))
			}
			if len(para) <= 4<<10 {
				chunks = append(chunks, chunk{start: pos, end: pos + len(para), heading: curHeading, text: trimmed})
			} else {
				// Split long blocks (e.g. large Markdown tables) by line so find pinpoints exact rows.
				linePos := pos
				for line := range strings.SplitAfterSeq(para, "\n") {
					if lt := strings.TrimSpace(line); lt != "" {
						chunks = append(chunks, chunk{start: linePos, end: linePos + len(line), heading: curHeading, text: lt})
					}
					linePos += len(line)
				}
			}
		}
		pos += len(para)
	}

	snippetAround := func(ch chunk, flat string, matchPos int) string {
		if len(flat) >= placeBytes {
			from := len(offset.Left(flat, max(0, matchPos-placeBytes/2)))
			return offset.Left(flat[from:], placeBytes)
		}
		// Include surrounding document text when the matched paragraph (e.g. a heading) is short.
		winStart := ch.start
		if half := (placeBytes - len(flat)) / 2; half > 0 && winStart > 0 {
			before := offset.Right(v.text[:ch.start], half)
			winStart = ch.start - len(before)
		}
		window := strings.Join(strings.Fields(v.text[winStart:min(len(v.text), winStart+placeBytes*2)]), " ")
		return offset.Left(window, placeBytes)
	}

	run := func(find func(string) []int) []docPlace {
		found := []docPlace{}
		for _, ch := range chunks {
			if len(found) >= maxPlaces {
				return found
			}
			flat := strings.Join(strings.Fields(ch.text), " ")
			at := find(links.Fold(flat))
			for _, p := range at[:min(len(at), placesOnPage)] {
				if len(found) >= maxPlaces {
					return found
				}
				found = append(found, docPlace{
					Label:  ch.heading,
					Offset: ch.start,
					Text:   snippetAround(ch, flat, p),
				})
			}
		}
		return found
	}

	found := run(func(s string) []int { return allOf(s, strings.Join(words, " ")) })
	if len(found) == 0 {
		found = run(func(s string) []int {
			for _, word := range words {
				if !strings.Contains(s, word) {
					return nil
				}
			}
			return allOf(s, slices.MaxFunc(words, func(a, b string) int { return len(a) - len(b) }))
		})
	}
	return found
}

// TextOfDocument returns the extracted Markdown text of a structured document as read_asset returns it.
func TextOfDocument(ctx context.Context, name string, data []byte) (string, error) {
	v, err := readDocument(ctx, name, data)
	return v.text, err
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
