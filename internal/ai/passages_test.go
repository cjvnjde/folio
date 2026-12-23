package ai

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/jpeg"
	"image/png"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestNumberedPassages(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Editable != nil || in.Lines != 0 || !in.Selection || len(in.Passages) != 2 || strings.Contains(in.Messages[1].Content, "private gap") {
			t.Errorf("unexpected scope: %+v", in.input)
		}
		sendTool(w, "edit", "apply_edits", `{"reply":"Changed the second word.","edits":[{"regionId":"@selection:7","expected":"word","replacement":"second"}]}`)
	})
	const prefix = "word\r\n🌱 private gap "
	q := snapshot("passages", prefix+"word")
	q.Prompt = "Use @selection:1 as context. Rewrite @selection:7"
	q.Passages = []Passage{{ID: 1, From: 0, To: 4, Quote: "word"}, {ID: 7, From: units(prefix), To: units(prefix) + 4, Quote: "word"}}
	_, done := runEvents(t, mux, q)
	if done.Error != "" || len(done.Edits) != 1 || done.Edits[0].From != units(prefix) || done.Edits[0].To != units(prefix)+4 {
		t.Fatalf("wrong edit: %+v", done)
	}
	chats, err := s.conversations(t.Context(), "main", -1, 0)
	if err != nil || len(chats) != 1 || len(chats[0].Messages) != 2 || !slices.Equal(chats[0].Messages[0].Passages, q.Passages) || len(chats[0].Messages[1].Passages) != 0 {
		t.Fatalf("lost private references: %+v %v", chats, err)
	}
	q.Passages = q.Passages[1:]
	work, err := s.prepare(q)
	if err != nil || work.in.Editable == nil || work.in.Editable.from != units(prefix) || work.in.Editable.Text != "word" {
		t.Fatalf("single selection did not keep its exact offset: %v", err)
	}
}

func TestInvalidPassages(t *testing.T) {
	s, _, _ := fixture(t, nil)
	q := snapshot("invalid", "two\r\ntwo")
	q.Prompt = "Compare @selection:1 and @selection:2"
	first := Passage{ID: 1, From: 0, To: 3, Quote: "two"}
	for _, bad := range []Passage{
		{ID: 0, From: 5, To: 8, Quote: "two"},
		{ID: 1, From: 5, To: 8, Quote: "two"},
		{ID: 2, From: 5, To: 8, Quote: "one"},
		{ID: 2, From: 3, To: 4, Quote: "\r"},
		{ID: 2, From: 3, To: 3},
	} {
		q.Passages = []Passage{first, bad}
		if _, err := s.prepare(q); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	q.Passages = []Passage{first}
	q.Selection = &Selection{From: &first.From, To: 3, Quote: "two"}
	if _, err := s.prepare(q); err != errRequest {
		t.Errorf("accepted mixed scopes: %v", err)
	}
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
	if _, err := work.lookup(call); err != nil || len(work.media) != 1 {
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
	if _, err := work.lookup(call); !correctable(err) {
		t.Fatal("allowed a repeated read")
	}
}

func TestPassageHistoryUpgrade(t *testing.T) {
	s, _, _ := fixture(t, nil)
	// Reproduce a database from before numbered references.
	if _, err := s.db.Exec(`ALTER TABLE ai_turns DROP COLUMN passages;
 INSERT INTO ai_turns(request_id,document_id,conversation_id,prompt,reply,started,finished)
 VALUES ('old','main','chat','question','reply',1,2)`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := ensurePassages(s.db); err != nil {
			t.Fatal(err)
		}
	}
	chats, err := s.conversations(t.Context(), "main", -1, 0)
	if err != nil || len(chats) != 1 || len(chats[0].Messages) != 2 || chats[0].Messages[0].Text != "question" || len(chats[0].Messages[0].Passages) != 0 {
		t.Fatalf("previous chat unavailable: %+v %v", chats, err)
	}
}
