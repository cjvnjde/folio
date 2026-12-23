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
	"os"
	"strings"
	"sync/atomic"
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
		if in.Editable == nil || in.Editable.Text != "one" || len(in.ReadOnly) != 1 || in.ReadOnly[0].File != "label.TSX" || in.ReadOnly[0].Text != source {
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
	from := 0
	q.Selection = &Selection{From: &from, To: 3, Quote: "one"}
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

func (s linkOnlyStore) Asset(id string) (*os.File, vault.Entry, error) {
	s.t.Errorf("opened link-only asset %s", id)
	return s.Store.Asset(id)
}

func TestReadAttachmentOnDemand(t *testing.T) {
	var calls atomic.Int32
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if len(in.Files) != 2 || !in.Files[0].LinkOnly || !in.Files[1].OnDemand || strings.Contains(in.Messages[1].Content, "not attached") {
			t.Errorf("unexpected file scope: %+v", in.Files)
		}
		if calls.Add(1) == 1 {
			if len(in.ReadOnly) > 0 || strings.Contains(in.Messages[1].Content, "explicit reference") {
				t.Error("file content sent before a read")
			}
			sendTool(w, "read", "read_attachment", `{"path":"Extra.md"}`)
			return
		}
		if len(in.ReadOnly) != 1 || in.ReadOnly[0].Text != "explicit reference" {
			t.Errorf("wrong context: %+v", in.ReadOnly)
		}
		sendChunks(w, "done")
	})
	q := snapshot("on-demand", "one two")
	q.AutoIDs = []string{"extra"}
	q.LinkIDs = []string{"other"}
	if _, done := runEvents(t, mux, q); done.Error != "" || done.Reply != "done" || calls.Load() != 2 {
		t.Fatal(done)
	}
	work, err := s.prepare(q)
	if err != nil {
		t.Fatal(err)
	}
	var call toolCall
	call.Function.Name = "read_attachment"
	for _, args := range []string{`{"path":"Other.md"}`, `{"path":"../Extra.md"}`, `{"path":"Main.md"}`} {
		call.Function.Arguments = args
		if _, err := work.lookup(t.Context(), call); !correctable(err) {
			t.Fatalf("read outside scope: %s, %v", args, err)
		}
	}
	if _, err := store.Apply(vault.Operation{DeviceID: "test", DeviceSequence: 4, OpID: "changed", EntityID: "extra", Kind: "edit", BaseRevision: 1, Text: "new contents"}); err != nil {
		t.Fatal(err)
	}
	call.Function.Arguments = `{"path":"Extra.md"}`
	if _, err := work.lookup(t.Context(), call); err != errSnapshot {
		t.Fatalf("read a changed file: %v", err)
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
		sendTool(w, "add", "apply_edits", `{"reply":"Linked","edits":[{"regionId":"part-1","expected":"two","replacement":"two `+link+`"}]}`)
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

func TestLargeImageOnDemand(t *testing.T) {
	s, store, _ := fixture(t, nil)
	var data bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.NoCompression}
	if err := enc.Encode(&data, image.NewRGBA(image.Rect(0, 0, 1800, 450))); err != nil || data.Len() <= 2<<20 {
		t.Fatalf("invalid fixture: %v", err)
	}
	addAsset(t, store, "large", "assets/Photo.png", data.Bytes())
	q := snapshot("image", "one two")
	q.AutoIDs = []string{"large"}
	work, err := s.prepare(q)
	if err != nil || len(work.media) > 0 || !work.in.Files[0].OnDemand {
		t.Fatalf("unexpected initial image: %v", err)
	}
	var call toolCall
	call.Function.Name = "read_attachment"
	call.Function.Arguments = `{"path":"assets/Photo.png"}`
	if _, err := work.lookup(t.Context(), call); err != nil || len(work.media) != 1 {
		t.Fatalf("image read: %v", err)
	}
	raw := work.media[0].(map[string]any)["image_url"].(map[string]string)["url"]
	decoded, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(raw, "data:image/jpeg;base64,"))
	if err != nil || len(decoded) > 2<<20 {
		t.Fatalf("bad image payload: %v", err)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(decoded))
	if err != nil || cfg.Width != 1600 || cfg.Height != 400 {
		t.Fatalf("unexpected preview: %+v %v", cfg, err)
	}
	if _, err := work.lookup(t.Context(), call); !correctable(err) {
		t.Fatal("allowed a repeated read")
	}
}
