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
	"io"
	"net/http"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestMixedChatAttachments(t *testing.T) {
	const source = `export const label = <span>café</span>`
	const pdf = "%PDF-1.7\n%\xff\x00\n%%EOF\n"
	const gif = "GIF89a\x01\x00\x01\x00"
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct {
				Content jsontext.Value `json:"content"`
			} `json:"messages"`
		}
		var parts []struct {
			Type string `json:"type"`
			Text string `json:"text"`
			File struct {
				Name string `json:"filename"`
				Data string `json:"file_data"`
			} `json:"file"`
			Image struct {
				URL string `json:"url"`
			} `json:"image_url"`
		}
		var in input
		if json.UnmarshalRead(r.Body, &req) != nil || len(req.Messages) != 2 || json.Unmarshal(req.Messages[1].Content, &parts) != nil || len(parts) != 3 || parts[0].Type != "text" || json.Unmarshal([]byte(parts[0].Text), &in) != nil {
			t.Error("expected scoped text and two media parts")
			w.WriteHeader(400)
			return
		}
		if in.Editable == nil || *in.Editable.Text != "one" || len(in.ReadOnly) != 1 || in.ReadOnly[0].File != "label.TSX" || in.ReadOnly[0].Text != source {
			t.Errorf("source attachment escaped read-only scope: %+v", in)
		}
		if parts[1].Type != "file" || parts[1].File.Name != "Brief.PDF" || parts[1].File.Data != "data:application/pdf;base64,"+base64.StdEncoding.EncodeToString([]byte(pdf)) {
			t.Error("PDF not sent as a named, intact file part")
		}
		if parts[2].Type != "image_url" || parts[2].Image.URL != "data:image/gif;base64,"+base64.StdEncoding.EncodeToString([]byte(gif)) {
			t.Error("lost image alongside PDF")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		sendChunks(w, "Summary")
	})
	addAsset(t, store, "source", "label.TSX", []byte(source))
	addAsset(t, store, "pdf", "files/Brief.PDF", []byte(pdf))
	addAsset(t, store, "gif", "figure.gif", []byte(gif))
	q := snapshot("mixed", "one two")
	q.Selection = &Selection{From: 0, To: 3, Quote: "one"}
	q.ContextIDs = []string{"source", "pdf", "gif"}
	if _, e := runEvents(t, mux, q); e.Reply != "Summary" || e.Error != "" {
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
		{"large.pdf", "%PDF-1.7\n" + strings.Repeat(" ", 2<<20)},
	} {
		id := fmt.Sprintf("asset-%d", i)
		addAsset(t, store, id, invalid.name, []byte(invalid.data))
		q.ContextIDs = []string{id}
		if _, err := s.prepare(q); err != errContext {
			t.Errorf("expected refusal for %s, got %v", invalid.name, err)
		}
	}
}

func TestAttachmentsAreChargedOnEveryCall(t *testing.T) {
	calls := 0
	_, store, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		_, _ = io.Copy(io.Discard, r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		sendTool(w, fmt.Sprint(calls), "list_tags")
	})
	pdf := make([]byte, 2<<20)
	copy(pdf, "%PDF-1.7\n")
	addAsset(t, store, "pdf", "manual.pdf", pdf)
	addAsset(t, store, "gif", "chart.gif", []byte("GIF89a"))
	// Eight calls fit with just the 2 MiB PDF, but not with the image as well.
	for want, ids := range map[int][]string{8: {"pdf"}, 7: {"pdf", "gif"}} {
		calls = 0
		q := snapshot(fmt.Sprint("calls-", want), "one two")
		q.ContextIDs = ids
		if _, e := runEvents(t, mux, q); e.Error != errCalls.Error() || calls != want {
			t.Errorf("%v: %d calls, want %d: %s", ids, calls, want, e.Error)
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
		{"search_note", `{"id":"Other.md","query":"a"}`, "link_only"},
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
