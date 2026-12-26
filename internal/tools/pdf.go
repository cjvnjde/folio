package tools

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/pdf"
)

// Every model gets a PDF as text, with a mark at the start of each page, so it can read
// a long one in parts and name the page. That costs a fraction of the file itself, works
// with every provider, and Folio can look up what the model quotes. Pages with more than
// text, such as figures or scans, are shown as pictures on demand.

// pdfArgs are the arguments for it, of every tool that opens files.
type pdfArgs struct {
	Page int   `json:"page,omitempty" jsonschema:"Of a PDF: start at this page"`
	Show []int `json:"show,omitempty" jsonschema:"Of a PDF: see these pages as pictures instead, at most 4, for figures, tables, formulas and scans"`
}

const (
	// A paper has about three parts of this size. Smaller ones would cost more: with
	// each part the model reads the whole conversation again.
	pdfPart  = 32 << 10
	maxShown = 4

	noText = "(No text. It may be a scan or a picture.)"
)

// paper is a PDF as text.
type paper struct {
	title  string
	text   string
	starts []int // of the pages, in the text
}

// readPDF returns the text of a PDF.
func readPDF(ctx context.Context, r *pdf.Reader, data []byte) (paper, error) {
	if r == nil {
		return paper{}, problemOfPDF(pdf.ErrBroken)
	}
	doc, err := r.Read(ctx, data)
	if err != nil {
		return paper{}, problemOfPDF(err)
	}
	return joined(doc), nil
}

func joined(doc pdf.Document) paper {
	p := paper{title: offset.Left(doc.Title, 300)}
	text := strings.Builder{}
	for i, page := range doc.Pages {
		p.starts = append(p.starts, text.Len())
		fmt.Fprintf(&text, "[Page %d]\n%s\n\n", i+1, cmp.Or(page, noText))
	}
	p.text = strings.TrimSpace(text.String())
	return p
}

func problemOfPDF(err error) error {
	switch {
	case errors.Is(err, pdf.ErrLocked):
		return problem("unsupported", "This PDF needs a password, so it can't be read.")
	case errors.Is(err, pdf.ErrTooLarge):
		return problem("too_large", "This PDF is too large to read.")
	case errors.Is(err, pdf.ErrNoPage):
		return problem("invalid_arguments", "The PDF has no such page. pages says how many there are.")
	case errors.Is(err, pdf.ErrBroken):
		return problem("unsupported", "This PDF is damaged, so it can't be read.")
	}
	return err
}

// part adds a part of the text to an answer: from an offset, or from a page.
func (p paper) part(c *Call, in pdfArgs, at int, out Fields) error {
	if in.Page != 0 {
		if in.Page < 0 || in.Page > len(p.starts) {
			return problemOfPDF(pdf.ErrNoPage)
		}
		at = max(at, p.starts[in.Page-1])
	}
	if !between(p.text, at) {
		return problem("invalid_offset", "Pass nextOffset unchanged.")
	}
	text := offset.Left(p.text[at:], max(c.Limits.Page, pdfPart))
	if at += len(text); at < len(p.text) {
		out["nextOffset"] = at
	}
	if p.title != "" {
		out["title"] = p.title
	}
	out["pages"], out["text"] = len(p.starts), text
	return nil
}

// showPDF shows pages to the model.
func (c *Call) showPDF(name string, data []byte, pages []int) error {
	pages = slices.Compact(slices.Sorted(slices.Values(pages)))
	if len(pages) > maxShown {
		return problem("invalid_arguments", fmt.Sprintf("Look at no more than %d pages at once.", maxShown))
	}
	if c.PDFs == nil {
		return problemOfPDF(pdf.ErrBroken)
	}
	pictures, err := c.PDFs.Draw(c.Context, data, pages)
	if err != nil {
		return problemOfPDF(err)
	}
	for i, picture := range pictures {
		c.Media = append(c.Media, Media{fmt.Sprintf("%s, page %d", name, pages[i]), "image/jpeg", picture})
	}
	return nil
}

// Quoted tells whether the words of a quote are in a source.
type Quoted struct {
	Title string // of the source
	Found bool
	Page  int // of a PDF, where the quote starts
}

// quoted looks for a quote. An error says that it can be on a page that has only a
// picture.
func (p paper) quoted(quote string) (Quoted, error) {
	out := Quoted{Title: p.title, Found: Says(p.text, quote)}
	if !out.Found {
		if len(p.starts) > 0 && strings.Contains(p.text, noText) {
			return out, errors.New("a page has no text")
		}
		return out, nil
	}
	end := func(page int) int {
		if page < len(p.starts) {
			return p.starts[page]
		}
		return len(p.text)
	}
	// A quote can go on after the end of its page.
	for _, more := range []int{1, 2} {
		for i, start := range p.starts {
			if Says(p.text[start:end(i+more)], quote) {
				out.Page = i + 1
				return out, nil
			}
		}
	}
	return out, nil
}

// QuotedInPDF looks for a quote in an attachment. An error says that nobody can tell.
func QuotedInPDF(ctx context.Context, r *pdf.Reader, data []byte, quote string) (Quoted, error) {
	p, err := readPDF(ctx, r, data)
	if err != nil {
		return Quoted{}, err
	}
	return p.quoted(quote)
}

// TextOfPDF is the text of an attachment as read_asset returns it.
func TextOfPDF(ctx context.Context, r *pdf.Reader, data []byte) (string, error) {
	p, err := readPDF(ctx, r, data)
	return p.text, err
}
