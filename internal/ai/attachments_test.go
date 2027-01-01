package ai

import (
	"bytes"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"slices"
	"strings"
	"testing"

	"folio/internal/document/doctest"
	"folio/internal/pdf"
	"folio/internal/pdf/pdftest"
	"folio/internal/vault"
)

func TestMixedChatAttachments(t *testing.T) {
	const source = `export const label = <span>café</span>`
	const gif = "GIF89a\x01\x00\x01\x00"
	s, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Content jsontext.Value `json:"content"`
			} `json:"messages"`
		}
		var parts []struct {
			Type  string `json:"type"`
			Text  string `json:"text"`
			Image struct {
				URL string `json:"url"`
			} `json:"image_url"`
		}
		var in input
		if json.UnmarshalRead(r.Body, &req) != nil || len(req.Messages) != 2 {
			t.Error("expected scoped text and a picture")
			w.WriteHeader(400)
			return
		}
		if strings.Contains(string(req.Messages[0].Content), "Name a chat by its topic.") {
			w.Header().Set("Content-Type", "text/event-stream")
			sendChunks(w, "Title")
			return
		}
		if json.Unmarshal(req.Messages[1].Content, &parts) != nil || len(parts) != 2 || parts[0].Type != "text" || json.Unmarshal([]byte(parts[0].Text), &in) != nil {
			t.Error("expected scoped text and a picture")
			w.WriteHeader(400)
			return
		}
		if in.Editable == nil || *in.Editable.Text != "one" || len(in.ReadOnly) != 2 || in.ReadOnly[0].File != "label.TSX" || in.ReadOnly[0].Text != source {
			t.Errorf("source attachment escaped read-only scope: %+v", in)
		}
		if in.ReadOnly[1].File != "files/Brief.PDF" || in.ReadOnly[1].Text != "[Page 1]\nIn brief" {
			t.Errorf("the PDF is %+v", in.ReadOnly[1])
		}
		if want := []string{"Broken.pdf was left out: This PDF is damaged, so it can't be read."}; !slices.Equal(in.Omissions, want) {
			t.Error(in.Omissions)
		}
		if parts[1].Type != "image_url" || parts[1].Image.URL != "data:image/gif;base64,"+base64.StdEncoding.EncodeToString([]byte(gif)) {
			t.Error("lost image alongside PDF")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendChunks(w, "Summary")
	})
	addAsset(t, store, "source", "label.TSX", []byte(source))
	s.pdfs = pdftest.Reader()
	addAsset(t, store, "pdf", "files/Brief.PDF", pdftest.File("", "In brief"))
	addAsset(t, store, "broken", "Broken.pdf", []byte("%PDF-1.7\n%%EOF\n"))
	addAsset(t, store, "gif", "figure.gif", []byte(gif))
	q := snapshot("mixed", "one two")
	q.Selection = &Selection{From: 0, To: 3, Quote: "one"}
	q.ContextIDs = []string{"source", "pdf", "gif", "broken"}
	if _, e := runEvents(t, mux, q); !strings.HasPrefix(e.Reply, "Summary\n") || e.Error != "" {
		t.Fatalf("mixed attachments failed: %+v", e)
	}
}

func TestAttachmentTypesAndBudget(t *testing.T) {
	s, store, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) {
		t.Error("unexpected provider request")
	})
	q := snapshot("bounded", "one two")
	for i, invalid := range []struct {
		name string
		data string
	}{
		{"fake.pdf", "ordinary text"},
		{"renamed.pdf", "GIF89a"},
		{"renamed.go", "%PDF-1.7\n%%EOF"},
		{"binary.py", "a\x00b"},
		{"invalid.rs", "\xff"},
		{"unknown.bin", "not source code"},
		{"large.pdf", "%PDF-1.7\n" + strings.Repeat(" ", pdf.MaxBytes)},
	} {
		id := fmt.Sprintf("asset-%d", i)
		addAsset(t, store, id, invalid.name, []byte(invalid.data))
		q.ContextIDs = []string{id}
		if _, err := s.prepare(q); err != errContext {
			t.Errorf("expected refusal for %s, got %v", invalid.name, err)
		}
	}
}

type linkOnlyStore struct {
	*vault.Store
	t *testing.T
}

func (s linkOnlyStore) Read(id string) (vault.Document, error) {
	if id != "main" {
		s.t.Errorf("opened link-only document %s", id)
	}
	return s.Store.Read(id)
}

func (s linkOnlyStore) Asset(id string) (vault.Content, vault.Entry, error) {
	s.t.Errorf("opened link-only asset %s", id)
	return s.Store.Asset(id)
}

func TestReadAFileOnDemand(t *testing.T) {
	calls := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Files) != 2 || !in.Files[0].LinkOnly || !in.Files[1].OnDemand || len(in.ReadOnly) > 0 || strings.Contains(in.Messages[1].Content, "not attached") || strings.Contains(in.Messages[1].Content, "explicit reference") {
			t.Errorf("unexpected file scope: %+v", in.Files)
		}
		if calls++; calls == 1 {
			sendTool(w, "read", "read", `{"id":"Extra.md"}`)
			return
		}
		if !strings.Contains(in.Messages[3].Content, "explicit reference") {
			t.Error(in.Messages[3].Content)
		}
		sendChunks(w, "done")
	})
	q := snapshot("on-demand", "one two")
	q.AutoIDs, q.LinkIDs = []string{"extra"}, []string{"other"}
	if _, done := runEvents(t, mux, q); done.Error != "" || done.Reply != "done" || calls != 2 {
		t.Fatal(done)
	}
	w := prepared(t, s, q)
	for _, step := range []struct{ tool, args, want string }{
		{"read", `{"id":"Other.md"}`, "link_only"},
		{"grep", `{"path":"Other.md","pattern":"a"}`, "link_only"},
		{"grep", `{"pattern":"other"}`, `"files":[]`},
		{"write_note", `{"id":"Other.md","text":""}`, "link_only"},
		{"read", `{"id":"../Extra.md"}`, "not_found"},
	} {
		if got := use(t, w, step.tool, step.args); !strings.Contains(got, step.want) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
	if _, err := store.Apply(vault.Operation{DeviceID: "test", DeviceSequence: 4, OpID: "changed", EntityID: "extra", Kind: "edit", BaseRevision: 1, Text: "new contents"}); err != nil {
		t.Fatal(err)
	}
	// A file that changed since then is read and edited as it is now.
	if got := use(t, w, "read", `{"id":"Extra.md"}`); !strings.Contains(got, "new contents") {
		t.Error(got)
	}
	use(t, w, "move_entry", `{"id":"Extra.md","path":"More.md"}`)
	use(t, w, "patch_note", `{"id":"More.md","edits":[{"expectedText":"new","replacement":"newer"}]}`)
	if _, actions := w.proposal(); summed(actions) != "edit Extra.md #extra new=newer\nmove Extra.md > More.md #extra" || actions[0].Entry.Revision != 2 || actions[0].Entry.Path != "Extra.md" {
		t.Errorf("%s %+v", summed(actions), actions[0].Entry)
	}
	image := describeFile("Main.md", vault.Entry{Path: "assets/Test image.PNG"})
	if image.Image != "![Test image.PNG](assets/Test%20image.PNG)" {
		t.Fatal(image)
	}
}

func TestLinkOnlyChat(t *testing.T) {
	const link = "[Guide (1).zip](assets/Guide%20%281%29.zip)"
	service, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Files) != 2 || !in.Files[0].LinkOnly || in.Files[0].Markdown != link || in.Files[0].Bytes <= 2<<20 || !in.Files[1].LinkOnly || in.Files[1].Markdown != "[Extra](Extra.md)" || len(in.ReadOnly) != 0 || strings.Contains(in.Messages[1].Content, "explicit reference") {
			t.Errorf("wrong link metadata: %+v", in.Files)
		}
		sendTool(w, "add", "patch_note", `{"id":"Main.md","finalReply":"Linked","edits":[{"expectedText":"two","replacement":"two `+link+`"}]}`)
	})
	addAsset(t, store, "zip", "assets/Guide (1).zip", bytes.Repeat([]byte("hidden"), 512<<10))
	service.docs = linkOnlyStore{store, t}
	q := snapshot("linkonly", "one two")
	q.LinkIDs = []string{"zip", "extra"}
	_, done := runEvents(t, mux, q)
	if done.Error != "" || len(done.Edits) != 1 || done.Edits[0].Replacement != "two "+link {
		t.Fatal(done)
	}
	if doc, err := store.Read("main"); err != nil || doc.Text != "one two" {
		t.Fatal("AI wrote directly to the note")
	}
	q.ID = "duplicate"
	q.ContextIDs = []string{"extra"}
	call(t, mux, "POST", "/api/ai/runs", q, 400)
}

// Of a file that the owner shared by name only, the model learns the name and
// nothing of what is in it: no word, no tag, no link and no copy.
func TestALinkOnlyFileKeepsItsContents(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{
		"Pay/Salary.md": "The salary of Ana has a bonus. #payroll #work\n\nSee [[Extra]].",
		"Plan.md":       "Ask about [[Salary]]. #work",
	})
	addAsset(t, store, "sheet", "Pay/Numbers.csv", []byte("ana,9000\n"))
	addAsset(t, store, "board", "Pay/Board.excalidraw", []byte(`{"type":"excalidraw","elements":[]}`))
	q := snapshot("names", "one two")
	q.LinkIDs = []string{"Pay-Salary-md", "sheet", "board"}
	w := prepared(t, s, q)
	const none = `"hits":[]`
	for _, step := range []struct{ tool, args, want, hidden string }{
		// It is found by its path, whether the words are in its text too or not.
		{"search", `{"query":"salary"}`, "Pay/Salary.md", "Ana"},
		{"search", `{"query":"SALARY pay"}`, "Pay/Salary.md", "Ana"},
		{"search", `{"query":"numbers"}`, "Pay/Numbers.csv", "9000"},
		{"search", `{"query":"bonus"}`, none, ""},
		{"search", `{"query":"salary bonus"}`, none, ""},
		{"search", `{"query":"work","folder":"Pay"}`, none, ""},
		{"search", `{"tag":"payroll"}`, none, ""},
		{"search", `{"query":"salary","tag":"payroll"}`, none, ""},
		{"list_tags", `{}`, `"notes":1`, "payroll"},
		{"backlinks", `{"id":"Extra.md"}`, none, ""},
		{"outbound_links", `{"id":"Pay/Salary.md"}`, "link_only", "Extra"},
		// What other notes say about it is theirs.
		{"backlinks", `{"id":"Pay/Salary.md"}`, "Plan.md", ""},
		{"outbound_links", `{"id":"Plan.md"}`, "Pay/Salary.md", ""},
		// A copy has the same contents.
		{"duplicate_file", `{"path":"Copy.csv","sourceId":"Pay/Numbers.csv"}`, "Copy.csv", ""},
		{"read_asset", `{"id":"Copy.csv"}`, "link_only", "9000"},
		{"duplicate_file", `{"path":"Copy.md","sourceId":"Pay/Salary.md"}`, "link_only", "Ana"},
		{"duplicate_file", `{"path":"Copy.excalidraw","sourceId":"Pay/Board.excalidraw"}`, "Copy.excalidraw", ""},
		{"read_canvas", `{"id":"Copy.excalidraw"}`, "link_only", ""},
	} {
		got := use(t, w, step.tool, step.args)
		if !strings.Contains(got, step.want) || step.hidden != "" && strings.Contains(got, step.hidden) {
			t.Errorf("%s %s: %s", step.tool, step.args, got)
		}
	}
	if refs := w.Links("Pay-Salary-md"); len(refs.Outbound) > 0 {
		t.Error("the links of a file are part of its contents:", refs.Outbound)
	}
}

func TestLargePictures(t *testing.T) {
	s, store, _ := fixture(t, nil)
	var data bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.NoCompression}
	if err := enc.Encode(&data, image.NewRGBA(image.Rect(0, 0, 1800, 450))); err != nil || data.Len() <= 2<<20 {
		t.Fatalf("invalid fixture: %v", err)
	}
	addAsset(t, store, "large", "assets/Photo.png", data.Bytes())
	check := func(part contentPart) {
		t.Helper()
		decoded, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(part.ImageURL.URL, "data:image/jpeg;base64,"))
		if err != nil || len(decoded) > 2<<20 {
			t.Fatalf("bad image payload: %v", err)
		}
		cfg, err := jpeg.DecodeConfig(bytes.NewReader(decoded))
		if err != nil || cfg.Width != 1600 || cfg.Height != 400 {
			t.Fatalf("unexpected preview: %+v %v", cfg, err)
		}
	}
	q := snapshot("image", "one two")
	q.ContextIDs = []string{"large"}
	if w := prepared(t, s, q); len(w.media) != 1 {
		t.Error("the owner attached it")
	} else {
		check(w.media[0])
	}
	q.ContextIDs, q.AutoIDs = nil, []string{"large"}
	w := prepared(t, s, q)
	if len(w.media) > 0 || !w.in.Files[0].OnDemand {
		t.Fatal("unexpected initial image")
	}
	for range 2 {
		use(t, w, "read_asset", `{"id":"assets/Photo.png"}`)
	}
	var shown []contentPart
	for _, m := range w.toolHistory {
		if parts, ok := m.Content.([]contentPart); ok {
			shown = append(shown, parts[1])
		}
	}
	if len(shown) != 1 {
		t.Fatalf("%d pictures of one file", len(shown))
	}
	check(shown[0])
}

// A folder that the owner names goes along by its path, with the projects that hold there.
func TestAMessageNamesAFolder(t *testing.T) {
	s, store, _ := fixture(t, nil)
	addNotes(t, store, map[string]string{"Trips/Project.md": "Only by train.", "Trips/Norway/Oslo.md": "one"})
	tree, _ := store.Tree()
	at := slices.IndexFunc(tree, func(e vault.Entry) bool { return e.Kind == vault.KindFolder && e.Path == "Trips/Norway" })
	if at < 0 {
		t.Fatal("the vault has no entry for the folder")
	}
	folder := tree[at].ID
	projects := []project{{Path: "Trips/Project.md", Text: "Only by train."}}
	for name, q := range map[string]RunRequest{"in a note": snapshot("ask", "one two"), "in a chat of its own": {ID: "own", Prompt: "Hello"}} {
		q.AutoIDs = []string{folder, "extra"}
		in := prepared(t, s, q).in
		if !slices.Equal(in.Folders, []string{"Trips/Norway"}) || in.AboutFolders == "" || len(in.Files) != 1 || in.Files[0].Path != "Extra.md" {
			t.Errorf("%s: %+v %+v", name, in.Folders, in.Files)
		}
		if !slices.Equal(in.Projects, projects) {
			t.Errorf("%s: %+v", name, in.Projects)
		}
	}
	q := snapshot("ask", "one two")
	if in := prepared(t, s, q).in; in.Folders != nil || in.AboutFolders != "" {
		t.Errorf("without a folder: %+v", in.Folders)
	}
	q.ContextIDs = []string{folder}
	if _, err := s.prepare(q); err != errContext {
		t.Errorf("a folder has no contents to send: %v", err)
	}
}

func TestDocumentChatAttachments(t *testing.T) {
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		var in input
		if json.UnmarshalRead(r.Body, &req) != nil || len(req.Messages) != 2 {
			t.Error("unexpected request payload")
			w.WriteHeader(400)
			return
		}
		if req.Messages[0].Content == titlePolicy {
			w.Header().Set("Content-Type", "text/event-stream")
			sendChunks(w, "Title")
			return
		}
		if json.Unmarshal([]byte(req.Messages[1].Content), &in) != nil {
			t.Error("unexpected request payload")
			w.WriteHeader(400)
			return
		}
		files := map[string]string{}
		for _, frag := range in.ReadOnly {
			files[frag.File] += frag.Text
		}
		if !strings.Contains(files["Grant.docx"], "94.2%") || !strings.Contains(files["Lab.xlsx"], "Catalyst-A") || !strings.Contains(files["Analysis.ipynb"], "Peak frequency: 440.0") {
			t.Errorf("missing extracted attachment text: %+v", files)
		}
		if want := []string{"Corrupt.docx was left out: This document is damaged, so it can't be read."}; !slices.Equal(in.Omissions, want) {
			t.Errorf("unexpected omissions: %+v", in.Omissions)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendChunks(w, "OK")
	})
	addAsset(t, store, "docx", "Grant.docx", doctest.DOCX("Grant"))
	addAsset(t, store, "xlsx", "Lab.xlsx", doctest.XLSX("Lab"))
	addAsset(t, store, "ipynb", "Analysis.ipynb", doctest.IPYNB("Notebook"))
	addAsset(t, store, "bad", "Corrupt.docx", []byte("not a docx"))

	q := snapshot("doc-attach", "one two")
	q.ContextIDs = []string{"docx", "xlsx", "ipynb", "bad"}
	if _, e := runEvents(t, mux, q); e.Error != "" || !strings.HasPrefix(e.Reply, "OK\n") {
		t.Fatalf("document attachment run failed: %+v", e)
	}
}
