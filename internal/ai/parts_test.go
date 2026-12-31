package ai

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"slices"
	"strings"
	"testing"

	"folio/internal/pdf/pdftest"
)

// What the owner points at in a file is there to read. It narrows nothing in the note.
func TestPartsOfFiles(t *testing.T) {
	s, store, _ := fixture(t, nil)
	s.pdfs = pdftest.Reader()
	const paper = "paper"
	addAsset(t, store, paper, "Papers/Memory.pdf", pdftest.File("", "The reason is here.", "They forgot half of it", "The end"))
	q := snapshot("files", "one two")
	q.Prompt = "Does @quote:2 fit to @quote:1?"
	words := Passage{ID: 2, Quote: "They forgot half of it", File: paper, Page: 2}
	q.Passages = []Passage{words}
	w := prepared(t, s, q)
	want := []pointedPart{{ID: "@quote:2", Path: "Papers/Memory.pdf", Hash: w.hash(paper), Page: 2, Text: words.Quote}}
	if in := w.in; !slices.Equal(in.Parts, want) || in.Selection || in.Editable == nil || plainPart(t, in.Editable) != q.Text || in.Whole != nil {
		t.Errorf("%+v", in)
	}
	// All of the paper goes along, because the reason can be on another page.
	if in := w.in; len(in.ReadOnly) != 1 || in.ReadOnly[0].File != "Papers/Memory.pdf" || !strings.HasPrefix(in.ReadOnly[0].Text, "[Page 1]\nThe reason is here.") || !strings.HasSuffix(in.ReadOnly[0].Text, "The end") || len(in.Images)+len(in.Omissions) > 0 {
		t.Errorf("%+v", in)
	}
	q.Passages = append(q.Passages, Passage{ID: 1, From: 4, To: 7, Quote: "two"})
	if in := prepared(t, s, q).in; !slices.Equal(in.Parts, want) || !in.Selection || *in.Editable.Text != "two" || in.Editable.Anchored || plainPart(t, in.Whole) != q.Text {
		t.Errorf("%+v", in)
	}
	// A file can be gone by the time that a message goes out.
	q.Passages[0].File = "gone"
	if in := prepared(t, s, q).in; in.Parts[0].Path != "" || in.Parts[0].Text != words.Quote || len(in.ReadOnly) > 0 {
		t.Errorf("%+v", in)
	}
	frame := Frame{X: 10, Y: 10, Width: 20, Height: 20}
	for _, bad := range []Passage{
		{ID: 0, Quote: "word", File: paper},
		{ID: 1, Quote: "word", File: "../paper"},
		{ID: 1, Quote: "word", File: paper, Page: -1},
		{ID: 1, Quote: "wo\xffrd", File: paper},
		{ID: 1, Quote: strings.Repeat("word ", wholeScopeBytes/4), File: paper},
		{ID: 1, Quote: "word", File: paper, Place: strings.Repeat("a", maxPlace+1)},
		{ID: 1, File: paper, Page: 1, Frame: frame},
		{ID: 1, Image: true, To: 3, Quote: "one"},
		{ID: 1, Image: true, File: paper, Page: 1, Frame: Frame{X: -1, Y: 1, Width: 5, Height: 5}},
		{ID: 1, Image: true, File: paper, Page: 1, Frame: Frame{X: 90, Y: 1, Width: 20, Height: 5}},
		{ID: 1, Image: true, File: paper, Page: 1, Frame: Frame{X: 9, Y: 1, Width: 20}},
	} {
		q.Passages = []Passage{bad}
		if _, err := s.prepare(q); err == nil {
			t.Errorf("accepted %.80v", bad)
		}
	}
	quote, detail := Passage{ID: 1, Quote: "a", File: paper, Page: 1}, Passage{ID: 1, Image: true, File: paper, Page: 1, Frame: frame}
	q.Passages = []Passage{quote, detail}
	if in := prepared(t, s, q).in; in.Parts[0].ID != "@quote:1" || in.Parts[1].ID != "@image:1" {
		t.Errorf("each kind has its own numbers: %+v", in.Parts)
	}
	for _, twice := range []Passage{quote, detail} {
		q.Passages = []Passage{twice, twice}
		if _, err := s.prepare(q); err != errRequest {
			t.Errorf("two parts with one number: %v", err)
		}
	}
}

func TestFramesInAPDF(t *testing.T) {
	s, store, _ := fixture(t, nil)
	s.pdfs = pdftest.Reader()
	addAsset(t, store, "scan", "Scan.pdf", pdftest.File("", "First", "", "Third"))
	addAsset(t, store, "broken", "Broken.pdf", []byte("%PDF-1.7\n%%EOF\n"))
	q := snapshot("frames", "one two")
	half := Frame{Width: 100, Height: 25}
	q.Passages = []Passage{
		{ID: 1, Image: true, File: "scan", Page: 2, Frame: Frame{X: 10, Y: 10, Width: 20, Height: 20}},
		{ID: 2, Image: true, File: "scan", Page: 2, Frame: half}, {ID: 3, Image: true, File: "scan", Page: 1, Frame: half},
		{ID: 4, File: "broken", Page: 1, Quote: "words"},
	}
	w := prepared(t, s, q)
	if want := []string{"Scan.pdf, page 2", "@image:1", "@image:2", "Scan.pdf, page 1", "@image:3"}; !slices.Equal(w.in.Images, want) || len(w.media) != len(want) {
		t.Errorf("%q", w.in.Images)
	}
	if want := []string{"Broken.pdf was left out: This PDF is damaged, so it can't be read."}; !slices.Equal(w.in.Omissions, want) {
		t.Errorf("%q", w.in.Omissions)
	}
	if size := sizeOf(t, w.media[2]); size.X < 1200 || size.X != size.Y*3+size.Y/11 && size.X < 3*size.Y {
		t.Errorf("the detail is not sharp or has another shape: %v", size)
	}
	if w.in.Parts[1].Frame != half {
		t.Errorf("%+v", w.in.Parts)
	}
}

func sizeOf(t *testing.T, part contentPart) image.Point {
	t.Helper()
	_, data, _ := strings.Cut(part.ImageURL.URL, "base64,")
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		t.Fatal(err)
	}
	size, _, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	return image.Pt(size.Width, size.Height)
}

func TestPartsOfPictures(t *testing.T) {
	s, store, _ := fixture(t, nil)
	img := image.NewRGBA(image.Rect(0, 0, 2000, 1000))
	for x := range 200 {
		for y := range 100 {
			img.Set(1000+x, 500+y, color.Black)
		}
	}
	var data bytes.Buffer
	if err := png.Encode(&data, img); err != nil {
		t.Fatal(err)
	}
	addAsset(t, store, "chart", "Chart.png", data.Bytes())
	addAsset(t, store, "drawn", "Drawn.svg", []byte("<svg><circle r='4'/></svg>"))
	q := snapshot("pictures", "one two")
	q.Passages = []Passage{{ID: 1, Image: true, File: "chart"}, {ID: 2, Image: true, File: "chart", Frame: Frame{X: 50, Y: 50, Width: 10, Height: 10}}, {ID: 3, Image: true, File: "drawn", Frame: Frame{Width: 50, Height: 50}}}
	w := prepared(t, s, q)
	if !slices.Equal(w.in.Images, []string{"Chart.png", "@image:2"}) || w.in.Selection || len(w.in.Omissions) > 0 {
		t.Fatalf("%+v", w.in)
	}
	if parts := w.in.Parts; parts[0].Image != "![Chart.png](Chart.png)" && parts[0].Image != "![Chart](Chart.png)" || parts[1].Image != "" {
		t.Errorf("%+v", parts)
	}
	// A chat without a page can be about a picture, too.
	own := RunRequest{ID: "own", ConversationID: "own", Prompt: "What is @image:1?", Passages: q.Passages[:1]}
	if in := prepared(t, s, own).in; !slices.Equal(in.Images, []string{"Chart.png"}) || in.Parts[0].Path != "Chart.png" {
		t.Errorf("%+v", in)
	}
	if whole, detail := sizeOf(t, w.media[0]), sizeOf(t, w.media[1]); whole != image.Pt(2000, 1000) || detail != image.Pt(200, 100) {
		t.Error(whole, detail)
	}
	_, part, _ := strings.Cut(w.media[1].ImageURL.URL, "base64,")
	raw, _ := base64.StdEncoding.DecodeString(part)
	detail, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if r, _, _, _ := detail.At(100, 50).RGBA(); r > 0x1000 {
		t.Error("the detail shows another place")
	}
	// A drawing goes along as its source.
	if len(w.in.ReadOnly) != 1 || w.in.ReadOnly[0].File != "Drawn.svg" {
		t.Errorf("%+v", w.in.ReadOnly)
	}
}

func TestPartsOfLongFiles(t *testing.T) {
	s, store, _ := fixture(t, nil)
	s.pdfs = pdftest.Reader()
	pages := make([]string, 60)
	for i := range pages {
		pages[i] = fmt.Sprintf("Page %d says this. ", i+1) + strings.Repeat("More words. ", 250)
	}
	addAsset(t, store, "book", "Book.pdf", pdftest.File("", pages...))
	table := "Name,Size\n" + strings.Repeat("row,1\n", 15000) + "Needle,42\n" + strings.Repeat("row,2\n", 15000)
	addAsset(t, store, "table", "Table.csv", []byte(table))
	q := snapshot("long", "one two")
	q.Passages = []Passage{{ID: 1, File: "book", Page: 1, Quote: "Page 1 says"}, {ID: 2, File: "book", Page: 40, Quote: "Page 40 says"}}
	in := prepared(t, s, q).in
	if len(in.ReadOnly) != 2 || !strings.HasPrefix(in.ReadOnly[0].Text, "[Page 1]") || !strings.Contains(in.ReadOnly[1].Text, "[Page 40]") || !strings.Contains(in.ReadOnly[1].Text, "[Page 39]") || strings.Contains(in.ReadOnly[1].Text, "[Page 60]") {
		t.Fatalf("%.300v", in.ReadOnly)
	}
	if size := len(in.ReadOnly[0].Text) + len(in.ReadOnly[1].Text); size > aroundPart || size < aroundPart-8<<10 {
		t.Error(size)
	}
	if len(in.Omissions) != 1 || !strings.Contains(in.Omissions[0], "of 60") {
		t.Errorf("%q", in.Omissions)
	}
	q.Passages = []Passage{{ID: 1, File: "table", Place: "row 15001, column Name", Quote: "Needle"}}
	in = prepared(t, s, q).in
	if in.Parts[0].Place == "" || len(in.ReadOnly) != 1 || !strings.Contains(in.ReadOnly[0].Text, "row,1\nNeedle,42\nrow,2") || len(in.Omissions) != 1 {
		t.Errorf("%.300v %q", in.ReadOnly, in.Omissions)
	}
}

// The owner points at what a slide or chapter shows, which is not always its text word for word.
func TestThePlaceOfAPartInADocument(t *testing.T) {
	const text = "[Slide 1]\n# Plan\n\nThe plan\n\n[Slide 2]\n**The** plan\n- One\n- Two"
	starts := []int{0, strings.Index(text, "[Slide 2]")}
	for name, c := range map[string]struct {
		part Passage
		want int
	}{
		"its words":                       {Passage{Page: 1, Quote: "The plan"}, strings.Index(text, "The plan")},
		"words that are also before":      {Passage{Page: 2, Quote: "plan"}, strings.LastIndex(text, "plan")},
		"only the first line is the same": {Passage{Page: 2, Quote: "One\nTwo"}, strings.Index(text, "One")},
		"words with signs in between":     {Passage{Page: 2, Quote: "The plan"}, starts[1]},
		"a slide that is gone":            {Passage{Page: 9, Quote: "Nothing"}, -1},
		"a part without words":            {Passage{Page: 2}, starts[1]},
	} {
		if got := placeOf(c.part, text, starts); got != c.want {
			t.Errorf("%s: at %d, want %d", name, got, c.want)
		}
	}
}

func TestACanvasIsReadWithItsTools(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addAsset(t, store, "board", "Plan.excalidraw", []byte(`{"type":"excalidraw","elements":[]}`))
	q := snapshot("board", "one two")
	q.Passages = []Passage{{ID: 1, Image: true, File: "board", Quote: "Start, End", Place: "a, b"}}
	w := prepared(t, s, q)
	if w.recall(); !slices.Contains(w.topics, "canvas") || len(w.in.ReadOnly)+len(w.in.Omissions) > 0 || w.in.Parts[0].Path != "Plan.excalidraw" {
		t.Errorf("%q %+v", w.topics, w.in)
	}
}

// A long text costs much, so a chat has it once.
func TestAPaperGoesAlongOnceInAChat(t *testing.T) {
	round := 0
	reason := strings.Repeat("The reason is here. ", 100)
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		round++
		all := in.said() + in.Messages[len(in.Messages)-1].Content
		if n := strings.Count(all, strings.TrimSpace(reason)); n != 1 {
			t.Errorf("message %d has the paper %d times", round, n)
		}
		if repeated := len(in.ReadOnly) == 0 && len(in.Omissions) == 1; repeated != (round > 1) {
			t.Errorf("message %d: %q", round, in.Omissions)
		}
		sendChunks(w, "ok")
	})
	s.pdfs = pdftest.Reader()
	addAsset(t, store, "paper", "Paper.pdf", pdftest.File("", reason, "Two"))
	q := snapshot("first", "one two")
	q.ConversationID = "chat"
	for i, id := range []string{"first", "second", "third"} {
		// Once as it was sent, once as the shorter transcript.
		if i == 2 {
			s.warm = 0
		}
		q.ID, q.Passages = id, []Passage{{ID: i + 1, File: "paper", Page: 2, Quote: "Two"}}
		if _, e := runEvents(t, mux, q); !strings.HasPrefix(e.Reply, "ok") {
			t.Fatalf("%+v", e)
		}
	}
}

func TestTitleOfAChatLeavesOutLabels(t *testing.T) {
	for prompt, want := range map[string]string{
		"\n Say hello \nto all":                      "Say hello",
		"@quote:1 @image:2 Compare these":            "Compare these",
		"Is @quote:1 the same as @selection:12?":     "Is @quote 1 the same as @selection 12?",
		"@image:3":                                   "@image 3",
		`What does \_\_init\_\_ do?`:                 "What does __init__ do?",
		`@[Slow \[old\] films](/chat/a1-b2) goes on`: "@Slow [old] films goes on",
	} {
		if got := heading(prompt); got != want {
			t.Errorf("heading(%q) = %q, want %q", prompt, got, want)
		}
	}
}
