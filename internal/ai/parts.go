package ai

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/v2"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/document"
	"folio/internal/offset"
	"folio/internal/pdf"
	"folio/internal/sheet"
	"folio/internal/tools"
	"folio/internal/vault"
)

// The owner can point at a part of a file: words of a PDF, a detail of a picture, shapes
// of a canvas, or words of a note that is not the page. What it means often depends on the
// rest, so all of the file goes along if it is not too long: its text, or the whole page or
// picture beside the detail.

const (
	// The most text of all these files. A PDF of about 25 pages has so much.
	aroundParts = 100 << 10
	// Of a longer file only what is around the part, up to this.
	aroundPart = 24 << 10
	// Where a part is, such as the names of a row and a column.
	maxPlace = 4 << 10
)

// A pointedPart is a part of a file that the owner points at.
type pointedPart struct {
	ID   string `json:"id"`
	Path string `json:"path,omitempty"`
	// Hash is that of the file.
	Hash string `json:"hash,omitempty"`
	// Image shows a whole picture in the page, for one that the owner wants there.
	Image string `json:"image,omitempty"`
	Page  int    `json:"page,omitzero"`
	Place string `json:"place,omitempty"`
	Frame Frame  `json:"frame,omitzero"`
	Text  string `json:"text,omitempty"`
}

// reference is how a prompt and an answer name a part.
func (p Passage) reference() string {
	if p.Image {
		return fmt.Sprintf("@image:%d", p.ID)
	}
	return fmt.Sprintf("@quote:%d", p.ID)
}

func (f Frame) valid() bool {
	const all = 100.01 // The browser rounds.
	return f == Frame{} || f.X >= 0 && f.Y >= 0 && f.Width > 0 && f.Height > 0 && f.X+f.Width <= all && f.Y+f.Height <= all
}

// validPassages checks what holds for all parts, without a look at the files.
func validPassages(passages []Passage) bool {
	seen := map[string]bool{}
	for _, p := range passages {
		if p.ID < 1 || seen[p.reference()] || p.Image && p.File == "" {
			return false
		}
		seen[p.reference()] = true
		if p.File == "" {
			if p.Note != "" && (!vault.ValidID(p.Note) || p.Quote == "" || !utf8.ValidString(p.Quote)) {
				return false
			}
			continue
		}
		if p.Note != "" || p.Quote == "" && !p.Image {
			return false
		}
		if !vault.ValidID(p.File) || p.Page < 0 || !p.Frame.valid() || len(p.Place) > maxPlace || !utf8.ValidString(p.Quote+p.Place) {
			return false
		}
	}
	return len(passages) <= maxPassages
}

// showParts puts what the owner points at in files and other notes in the input. The tools
// change those by their words, so it has no offsets.
func (w *work) showParts() error {
	total, room := 0, aroundParts
	files := []string{}
	of := map[string][]Passage{}
	here := w.inPage()
	for _, p := range w.Passages {
		if slices.Contains(here, p) {
			continue
		}
		owner := w.DocumentID
		if w.onFolder() {
			owner = ""
		}
		file := cmp.Or(p.File, p.Note, owner)
		if total += len(p.Quote); total > wholeScopeBytes {
			return errPassages
		}
		part := pointedPart{ID: p.reference(), Page: p.Page, Place: p.Place, Frame: p.Frame, Text: p.Quote}
		// It can be gone when a message waited. The words are there without it.
		if entry, ok := w.staged.Lookup(file); ok && !entry.Deleted && entry.Kind != vault.KindFolder {
			part.Path = entry.Path
			if !tools.IsCanvas(entry.Path) {
				part.Hash = w.hash(entry.ID)
			}
			if p.Image && p.Frame == (Frame{}) && p.Quote == "" {
				part.Image = describeFile(w.in.Document, entry).Image
			}
			if of[file] == nil {
				files = append(files, file)
			}
			of[file] = append(of[file], p)
		}
		w.in.Parts = append(w.in.Parts, part)
	}
	for _, id := range files {
		entry, _ := w.staged.Lookup(id)
		used, err := w.showAround(entry, of[id], room)
		if problem, ok := tools.AsProblem(err); ok {
			w.in.Omissions = append(w.in.Omissions, entry.Path+" was left out: "+problem.Message)
		} else if err != nil {
			// The question can be about more than this file.
			w.in.Omissions = append(w.in.Omissions, entry.Path+" was left out, because it can't be read.")
		}
		room -= used
	}
	return nil
}

// showAround adds a file with parts in it to the input, and tells how much text that was.
func (w *work) showAround(entry vault.Entry, parts []Passage, room int) (int, error) {
	if entry.Kind == vault.KindNote {
		doc, err := w.staged.Read(entry.ID)
		if err != nil {
			return 0, err
		}
		return w.includeAround(entry.Path, doc.Text, parts, room), nil
	}
	if tools.IsCanvas(entry.Path) || sheet.Is(entry.Path) {
		return 0, nil // read_canvas or read_asset shows it.
	}
	data, err := readAsset(w.staged, entry)
	if err != nil {
		return 0, err
	}
	mime := http.DetectContentType(data)
	switch {
	case mime == "application/pdf":
		if err := w.drawPages(entry.Path, data, parts); err != nil {
			return 0, err
		}
		pages, err := tools.PagesOfPDF(context.Background(), w.pdfs, data)
		if err != nil {
			return 0, err
		}
		return w.includePages(entry.Path, pages, parts, room), nil
	case tools.IsPicture(mime):
		return 0, w.showDetails(entry, mime, data, parts)
	case document.Supported(entry.Path):
		text, starts, err := tools.TextOfDocument(context.Background(), entry.Path, data)
		if err != nil {
			return 0, err
		}
		return w.includeAround(entry.Path, text, parts, room, starts...), nil
	case tools.TextFile(entry.Path, mime) && utf8.Valid(data) && bytes.IndexByte(data, 0) < 0:
		return w.includeAround(entry.Path, string(data), parts, room), nil
	}
	return 0, errContext
}

// drawPages shows the framed details of a PDF, each after its whole page.
func (w *work) drawPages(name string, data []byte, parts []Passage) error {
	var views []pdf.View
	var names []string
	for _, p := range parts {
		if p.Frame == (Frame{}) {
			continue
		}
		if whole := (pdf.View{Page: p.Page}); !slices.Contains(views, whole) {
			views, names = append(views, whole), append(names, fmt.Sprintf("%s, page %d", name, p.Page))
		}
		views, names = append(views, pdf.View{Page: p.Page, Area: pdf.Area(p.Frame)}), append(names, p.reference())
	}
	if len(views) == 0 {
		return nil
	}
	pictures, err := tools.DrawPDF(context.Background(), w.pdfs, data, views)
	if err != nil {
		return err
	}
	for i, picture := range pictures {
		w.addPicture(names[i], "image/jpeg", picture)
	}
	return nil
}

// showDetails shows a picture, and the framed details of it as sharp as the file has them.
func (w *work) showDetails(entry vault.Entry, mime string, data []byte, parts []Passage) error {
	if !slices.Contains(w.in.Images, entry.Path) {
		w.addPicture(entry.Path, mime, data)
	}
	f, _, err := w.staged.Asset(entry.ID)
	if err != nil {
		return err
	}
	defer f.Close()
	for _, p := range parts {
		if p.Frame == (Frame{}) {
			continue
		}
		detail, err := tools.Detail(f, pdf.Area(p.Frame))
		if err != nil {
			return err
		}
		w.addPicture(p.reference(), "image/jpeg", detail)
	}
	return nil
}

func (w *work) addPicture(name, mime string, data []byte) {
	w.media = append(w.media, imagePart(mime, data))
	w.in.Images = append(w.in.Images, name)
}

// includePages adds the text of a PDF, or only the pages around its parts.
func (w *work) includePages(name string, pages []string, parts []Passage, room int) int {
	if text := strings.Join(pages, ""); len(text) <= room {
		w.in.ReadOnly = append(w.in.ReadOnly, fragment{File: name, Text: text})
		return len(text)
	}
	left := min(room, aroundPart)
	used, chosen := 0, make([]bool, len(pages))
	for far := range pages {
		for _, p := range parts {
			at := min(max(p.Page, 1), len(pages)) - 1
			for _, i := range []int{at + far, at - far} {
				if i >= 0 && i < len(pages) && !chosen[i] && used+len(pages[i]) <= left {
					chosen[i], used = true, used+len(pages[i])
				}
			}
		}
	}
	for from := 0; from < len(pages); from++ {
		to := from
		for to < len(pages) && chosen[to] {
			to++
		}
		if to > from {
			w.in.ReadOnly = append(w.in.ReadOnly, fragment{File: name, Text: strings.Join(pages[from:to], "")})
			from = to
		}
	}
	w.in.Omissions = append(w.in.Omissions, fmt.Sprintf("Only the pages of %s around its parts were included, of %d. Look in the others with find of read_asset.", name, len(pages)))
	return used
}

// includeAround adds a text file, or only what is around its parts.
func (w *work) includeAround(name, text string, parts []Passage, room int, starts ...int) int {
	if len(text) <= room {
		w.in.ReadOnly = append(w.in.ReadOnly, fragment{File: name, Text: text})
		return len(text)
	}
	used, size := 0, min(room, aroundPart)/len(parts)
	for _, p := range parts {
		at := placeOf(p, text, starts)
		if at < 0 {
			continue
		}
		before := offset.Right(text[:at], size/2)
		around := before + offset.Left(text[at:], size/2)
		w.in.ReadOnly = append(w.in.ReadOnly, fragment{File: name, Text: around})
		used += len(around)
	}
	w.in.Omissions = append(w.in.Omissions, "Only the text of "+name+" around its parts was included.")
	return used
}

// placeOf finds the words of a part in a text, or gives -1. In a document, the slide or chapter
// that they are in begins at one of the starts. The owner sees it without the signs of Markdown,
// so words of more than one line are found by their first one.
func placeOf(p Passage, text string, starts []int) int {
	from := -1
	if p.Page > 0 && p.Page <= len(starts) {
		from = starts[p.Page-1]
	}
	first, _, _ := strings.Cut(p.Quote, "\n")
	for _, words := range []string{p.Quote, first} {
		if at := strings.Index(text[max(from, 0):], words); words != "" && at >= 0 {
			return max(from, 0) + at
		}
	}
	return from
}

// Text below this goes along again, although the chat has it already.
const repeatedBytes = 1 << 10

const isRepeated = " is in an earlier message of this chat, and did not change."

// alongside are files that go along with a message: texts, and pictures with their names.
type alongside struct {
	texts    []fragment
	names    []string
	pictures []contentPart
}

// withoutRepeats leaves out what an earlier message of the chat has. So a long PDF goes to
// the provider once, and not with each question about it. It is called again when earlier
// messages lost something.
func (w *work) withoutRepeats() {
	w.sendOnce()
	if w.along == nil {
		w.along = &alongside{w.in.ReadOnly, w.in.Images, w.media}
	}
	w.in.ReadOnly, w.in.Images, w.media, w.in.Repeated = nil, nil, nil, nil
	w.in.Omissions = slices.DeleteFunc(slices.Clone(w.in.Omissions), func(note string) bool { return strings.HasSuffix(note, isRepeated) })
	for _, f := range w.along.texts {
		if !w.hasText(f) {
			w.in.ReadOnly = append(w.in.ReadOnly, f)
		} else if note := "The text of " + f.File + isRepeated; !slices.Contains(w.in.Omissions, note) {
			w.in.Omissions = append(w.in.Omissions, note)
		}
	}
	shown := map[string]bool{}
	for _, m := range w.seen() {
		for _, url := range m.pictures() {
			shown[url] = true
		}
	}
	for i, picture := range w.along.pictures {
		// A detail has a new name each time, which the message needs.
		if name := w.along.names[i]; shown[picture.ImageURL.URL] && !strings.HasPrefix(name, "@") {
			w.in.Repeated = append(w.in.Repeated, name)
		} else {
			w.in.Images, w.media = append(w.in.Images, name), append(w.media, picture)
		}
	}
}

// hasText tells whether an earlier message has a text that is worth leaving out.
func (w *work) hasText(f fragment) bool {
	text, err := json.Marshal(f)
	if err != nil || len(text) < repeatedBytes {
		return false
	}
	has := func(m message) bool { return m.Role == "user" && strings.Contains(m.text(), string(text)) }
	return slices.ContainsFunc(w.attempt.messages, has) || slices.ContainsFunc(w.earlier, func(t turn) bool {
		return t.summary == "" && slices.ContainsFunc(t.transcript, has)
	})
}
