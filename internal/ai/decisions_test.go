package ai

import (
	"encoding/binary"
	"encoding/json/v2"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"

	"folio/internal/tools"
	"folio/internal/vault"
)

func TestDecisionModelDiscoveryAndSettings(t *testing.T) {
	t.Run("Gemini discovers native createDecision models", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v1beta/models" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"models":[
				{"name":"models/gemini-decision-2","inputTokenLimit":262144,"supportedGenerationMethods":["createDecision"]},
				{"name":"models/gemini-3.5-flash-lite","inputTokenLimit":1048576,"supportedGenerationMethods":["generateContent"],"thinking":true},
				{"name":"models/gemini-embedding-001","supportedGenerationMethods":["embedContent"]}
			]}`)
		}))
		defer srv.Close()

		p, _, _ := newBifrostProvider(nil, ProviderProtocolGemini, srv.URL+"/v1beta", "key", "", 1<<20, nil)
		defer p.remove()

		models, err := p.listModels(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		byID := map[string]AvailableModel{}
		for _, m := range models {
			byID[m.ID] = m
		}
		dec := byID["gemini-decision-2"]
		if !dec.Decision || dec.Chat || dec.Image || dec.Voice || dec.Embedding || dec.Window != 262144 {
			t.Fatalf("unexpected gemini-decision-2 classification: %+v", dec)
		}
		flash := byID["gemini-3.5-flash-lite"]
		if flash.Decision || !flash.Chat {
			t.Fatalf("unexpected gemini-3.5-flash-lite classification: %+v", flash)
		}
	})

	t.Run("OpenRouter merges native decision models without tainting chat models", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch {
			case r.URL.Path == "/v1/models" && r.URL.Query().Get("output_modalities") == "decisions":
				io.WriteString(w, `{"data":[
					{"id":"typesafe/jev-1.16","context_length":32768,"architecture":{"output_modalities":["decisions"]},"pricing":{"prompt":"0.000000042","completion":"0"}}
				]}`)
			case r.URL.Path == "/v1/models":
				io.WriteString(w, `{"data":[{"id":"openai/gpt-mini","architecture":{"output_modalities":["text"]}}]}`)
			case r.URL.Path == imageList || r.URL.Path == voiceList:
				io.WriteString(w, `{"data":[{"id":"openai/gpt-mini"}]}`)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		p, _, _ := newBifrostProvider(nil, ProviderProtocolOpenRouter, srv.URL+"/v1", "key", "", 1<<20, nil)
		defer p.remove()

		models, err := p.listModels(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		byID := map[string]AvailableModel{}
		for _, m := range models {
			byID[m.ID] = m
		}
		jev := byID["typesafe/jev-1.16"]
		if !jev.Decision || jev.Chat || jev.Window != 32768 || jev.price == nil || math.Abs(jev.price.Read-0.042) > 1e-6 {
			t.Fatalf("unexpected typesafe/jev-1.16 classification: %+v", jev)
		}
		chat := byID["openai/gpt-mini"]
		if chat.Decision || !chat.Chat {
			t.Fatalf("chat-only model should not be marked native decision: %+v", chat)
		}
	})

	t.Run("PUT /api/ai/models accepts native decision or chat models, rejects voice-only, preserves for older tabs", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			switch r.URL.Path {
			case "/v1/models":
				io.WriteString(w, `{"data":[
					{"id":"chat-a"},
					{"id":"decider-native","architecture":{"output_modalities":["decisions"]}},
					{"id":"voice-only","capabilities":{"chat":false,"image_generation":false}}
				]}`)
			case voiceList:
				io.WriteString(w, `{"data":[{"id":"voice-only"}]}`)
			default:
				http.NotFound(w, r)
			}
		}))
		defer srv.Close()

		store, err := vault.Open(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer store.Close()
		s, err := New(Settings{BaseURL: srv.URL + "/v1", Key: "k", MaxCalls: 4, MaxOutput: 1 << 20}, store)
		if err != nil {
			t.Fatal(err)
		}
		defer s.Close()
		mux := http.NewServeMux()
		s.Register(mux)

		// Accept native decision model.
		call(t, mux, "PUT", "/api/ai/models", ModelSettings{
			Model: "chat-a", Models: map[string][]string{"chat-a": {}}, ImageModels: []string{}, DecisionModel: "decider-native",
		}, 200)
		if got := s.Config().DecisionModel; got != "decider-native" {
			t.Fatalf("DecisionModel = %q, want decider-native", got)
		}

		// Older client omitting decisionModel preserves saved value.
		call(t, mux, "PUT", "/api/ai/models", map[string]any{
			"model": "chat-a", "models": map[string][]string{"chat-a": {}}, "imageModel": "", "imageModels": []string{},
		}, 200)
		if got := s.Config().DecisionModel; got != "decider-native" {
			t.Fatalf("omitted decisionModel should preserve saved value, got %q", got)
		}

		// Accept chat model for emulated decisions.
		call(t, mux, "PUT", "/api/ai/models", ModelSettings{
			Model: "chat-a", Models: map[string][]string{"chat-a": {}}, ImageModels: []string{}, DecisionModel: "chat-a",
		}, 200)
		if got := s.Config().DecisionModel; got != "chat-a" {
			t.Fatalf("DecisionModel = %q, want chat-a", got)
		}

		// Reject voice-only model.
		call(t, mux, "PUT", "/api/ai/models", ModelSettings{
			Model: "chat-a", Models: map[string][]string{"chat-a": {}}, ImageModels: []string{}, DecisionModel: "voice-only",
		}, 400)

		// Explicit empty string clears DecisionModel.
		call(t, mux, "PUT", "/api/ai/models", map[string]any{
			"model": "chat-a", "models": map[string][]string{"chat-a": {}}, "imageModel": "", "imageModels": []string{}, "decisionModel": "",
		}, 200)
		if got := s.Config().DecisionModel; got != "" {
			t.Fatalf("DecisionModel = %q, want empty", got)
		}
	})
}

func TestBifrostDecisionNativeAndEmulated(t *testing.T) {
	t.Run("Gemini native /v1beta/decisions", func(t *testing.T) {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{
				"id":"dec-1",
				"model":"gemini-decision-2",
				"answers":{
					"relevant":{"type":"noul","noul":0.88,"confidence":0.88},
					"tier":{"type":"score","score":1.75,"confidence":0.85}
				},
				"usage":{"total_input_tokens":120,"total_output_tokens":2}
			}`)
		}))
		defer srv.Close()

		p, _, _ := newBifrostProvider(nil, ProviderProtocolGemini, srv.URL+"/v1beta", "key", "", 1<<20, nil)
		defer p.remove()

		text := "Test note text"
		n1, n2 := "relevant", "tier"
		resp, u, err := p.decide(t.Context(), &schemas.BifrostDecisionRequest{
			Model: "gemini-decision-2",
			Input: schemas.DecisionInput{Text: &text},
			Questions: []schemas.DecisionQuestion{
				{Type: schemas.DecisionTypePredicate, Name: &n1, Instructions: schemas.NewDecisionText("Is this relevant?")},
				{Type: schemas.DecisionTypeScore, Name: &n2, Instructions: schemas.NewDecisionText("Rate tier"), Levels: []schemas.DecisionLevel{{Label: "Low"}, {Label: "Mid"}, {Label: "High"}}},
			},
		}, false)
		if err != nil {
			t.Fatal(err)
		}
		if gotPath != "/v1beta/decisions" {
			t.Fatalf("path = %q, want /v1beta/decisions", gotPath)
		}
		if len(resp.Answers) != 2 || resp.Answers[0].Probability == nil || math.Abs(*resp.Answers[0].Probability-0.88) > 1e-6 {
			t.Fatalf("unexpected predicate answer: %+v", resp.Answers)
		}
		if resp.Answers[1].Score == nil || math.Abs(*resp.Answers[1].Score-1.75) > 1e-6 {
			t.Fatalf("unexpected score answer: %+v", resp.Answers[1])
		}
		if u.Read != 120 {
			t.Fatalf("usage read = %d, want 120", u.Read)
		}
	})

	t.Run("OpenRouter native /api/alpha/decisions extracts usage cost", func(t *testing.T) {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{
				"id":"or-dec-1",
				"model":"typesafe/jev-1.16",
				"answers":{
					"ok":{"type":"noul","noul":0.94,"confidence":0.94}
				},
				"usage":{"input_tokens":200,"output_tokens":1,"cost":0.00012}
			}`)
		}))
		defer srv.Close()

		p, _, _ := newBifrostProvider(nil, ProviderProtocolOpenRouter, srv.URL+"/api/v1", "key", "", 1<<20, nil)
		defer p.remove()

		text := "Evidence"
		name := "ok"
		resp, u, err := p.decide(t.Context(), &schemas.BifrostDecisionRequest{
			Model: "typesafe/jev-1.16",
			Input: schemas.DecisionInput{Text: &text},
			Questions: []schemas.DecisionQuestion{
				{Type: schemas.DecisionTypePredicate, Name: &name, Instructions: schemas.NewDecisionText("Supported?")},
			},
		}, false)
		if err != nil {
			t.Fatal(err)
		}
		if gotPath != "/api/alpha/decisions" {
			t.Fatalf("path = %q, want /api/alpha/decisions", gotPath)
		}
		if len(resp.Answers) != 1 || resp.Answers[0].Probability == nil || math.Abs(*resp.Answers[0].Probability-0.94) > 1e-6 {
			t.Fatalf("unexpected answer: %+v", resp.Answers)
		}
		if !u.Billed || math.Abs(u.Cost-0.00012) > 1e-8 {
			t.Fatalf("expected billed cost 0.00012, got %+v", u)
		}
	})

	t.Run("Emulated chat model routes via Responses tool calling", func(t *testing.T) {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{
				"id":"resp-1",
				"object":"response",
				"status":"completed",
				"model":"chat-fast",
				"output":[{
					"id":"fc_1",
					"type":"function_call",
					"call_id":"call_1",
					"name":"emit_decision",
					"arguments":"{\"supported\":{\"value\":0.91,\"confidence\":0.91}}"
				}],
				"usage":{"input_tokens":80,"output_tokens":20,"total_tokens":100}
			}`)
		}))
		defer srv.Close()

		p, _, _ := newBifrostProvider(nil, ProviderProtocolOpenAI, srv.URL+"/v1", "key", "", 1<<20, nil)
		defer p.remove()

		text := "Claim and quote"
		name := "supported"
		resp, u, err := p.decide(t.Context(), &schemas.BifrostDecisionRequest{
			Model: "chat-fast",
			Input: schemas.DecisionInput{Text: &text},
			Questions: []schemas.DecisionQuestion{
				{Type: schemas.DecisionTypePredicate, Name: &name, Instructions: schemas.NewDecisionText("Does quote support claim?")},
			},
		}, true)
		if err != nil {
			t.Fatal(err)
		}
		if gotPath != "/v1/responses" {
			t.Fatalf("path = %q, want /v1/responses", gotPath)
		}
		if len(resp.Answers) != 1 || resp.Answers[0].Probability == nil || math.Abs(*resp.Answers[0].Probability-0.91) > 1e-6 {
			t.Fatalf("unexpected emulated answer: %+v", resp.Answers)
		}
		if u.Read != 80 || u.Written != 20 {
			t.Fatalf("unexpected emulated usage: %+v", u)
		}
	})

	t.Run("Native unsupported operation falls back automatically to emulation", func(t *testing.T) {
		var gotPath string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotPath = r.URL.Path
			w.Header().Set("Content-Type", "application/json")
			// Gemini Responses emulation sends :generateContent with a forced emit_decision tool call.
			io.WriteString(w, `{
				"candidates":[{
					"content":{"role":"model","parts":[{"functionCall":{"name":"emit_decision","args":{"ok":{"value":0.82,"confidence":0.82}}}}]},
					"finishReason":"STOP"
				}],
				"usageMetadata":{"promptTokenCount":40,"candidatesTokenCount":12,"totalTokenCount":52}
			}`)
		}))
		defer srv.Close()

		p, _, _ := newBifrostProvider(nil, ProviderProtocolGemini, srv.URL+"/v1beta", "key", "", 1<<20, nil)
		defer p.remove()

		text := "Check this"
		name := "ok"
		// Request emulate=false on a Gemini chat model; GeminiProvider.Decision returns
		// unsupported_operation, and bifrostProvider.decide retries with emulate=true.
		resp, _, err := p.decide(t.Context(), &schemas.BifrostDecisionRequest{
			Model: "gemini-3.5-flash-lite",
			Input: schemas.DecisionInput{Text: &text},
			Questions: []schemas.DecisionQuestion{
				{Type: schemas.DecisionTypePredicate, Name: &name, Instructions: schemas.NewDecisionText("Is this ok?")},
			},
		}, false)
		if err != nil {
			t.Fatal(err)
		}
		if gotPath != "/v1beta/models/gemini-3.5-flash-lite:generateContent" {
			t.Fatalf("path = %q, want :generateContent", gotPath)
		}
		if len(resp.Answers) != 1 || resp.Answers[0].Probability == nil || math.Abs(*resp.Answers[0].Probability-0.82) > 1e-6 {
			t.Fatalf("unexpected fallback answer: %+v", resp.Answers)
		}
	})
}

func vecBlob(v []float32) []byte {
	buf := make([]byte, len(v)*4)
	for i, f := range v {
		binary.LittleEndian.PutUint32(buf[i*4:], math.Float32bits(f))
	}
	return buf
}

func TestSemanticSearchRerankingAndFallback(t *testing.T) {
	var failRerank atomic.Bool
	var decisionCalls atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1beta/models":
			io.WriteString(w, `{"models":[
				{"name":"models/gemini-decision-2","supportedGenerationMethods":["createDecision"]},
				{"name":"models/gemini-embedding-001","supportedGenerationMethods":["embedContent"]},
				{"name":"models/gemini-3.5-flash-lite","supportedGenerationMethods":["generateContent"]}
			]}`)
		case "/v1beta/models/gemini-embedding-001:embedContent":
			io.WriteString(w, `{"embedding":{"values":[1.0, 0.0]}}`)
		case "/v1beta/models/gemini-embedding-001:batchEmbedContents":
			io.WriteString(w, `{"embeddings":[{"values":[1.0, 0.0]}]}`)
		case "/v1beta/decisions":
			decisionCalls.Add(1)
			if failRerank.Load() {
				http.Error(w, `{"error":{"message":"unavailable"}}`, http.StatusServiceUnavailable)
				return
			}
			var body struct {
				Input struct {
					Parts []struct {
						Text string `json:"text"`
					} `json:"parts"`
				} `json:"input"`
				Questions map[string]any `json:"questions"`
			}
			_ = json.UnmarshalRead(r.Body, &body)
			// Expect candidates ordered by cosine: [1] Noise.md (sim 0.90), [2] Sync.md (sim 0.50), [3] Rescue.md (sim 0.24).
			// Reranker drops [1] (score 0.1), puts [3] first (score 1.9), and keeps [2] second (score 1.2).
			io.WriteString(w, `{
				"id":"rerank-1",
				"model":"gemini-decision-2",
				"answers":{
					"item_1":{"type":"score","score":0.10},
					"item_2":{"type":"score","score":1.20},
					"item_3":{"type":"score","score":1.90}
				},
				"usage":{"total_input_tokens":50,"total_output_tokens":3}
			}`)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for i, n := range []struct{ id, path, text string }{
		{"n1", "Noise.md", "Soup recipe with carrots"},
		{"n2", "Sync.md", "Offline draft synchronization"},
		{"n3", "Rescue.md", "Conflict resolution after airplane mode"},
	} {
		if _, err := store.Apply(vault.Operation{
			Kind: "create", OpID: fmt.Sprintf("op-%d", i), EntityID: n.id, Path: n.path, Text: n.text, DeviceID: "test", DeviceSequence: int64(i + 1),
		}); err != nil {
			t.Fatal(err)
		}
	}

	s, err := New(Settings{
		Providers: []ProviderConfig{{Name: "gem", URL: srv.URL + "/v1beta", Protocol: ProviderProtocolGemini, Key: "k"}},
		MaxCalls:  4, MaxOutput: 1 << 20,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: "env_gem::gemini-3.5-flash-lite", Models: map[string][]string{"env_gem::gemini-3.5-flash-lite": {}},
		ImageModels: []string{}, DecisionModel: "env_gem::gemini-decision-2",
	}, 200)

	// Populate embeddings directly for deterministic cosine scores:
	// n1: 0.90, n2: 0.50, n3: 0.24 (below normal 0.28 cutoff, above rerank 0.20 cutoff!).
	s.indexer.mu.Lock()
	s.indexer.activeModel = "env_gem::gemini-embedding-001"
	s.indexer.mu.Unlock()
	for _, row := range []struct {
		id      string
		vec     []float32
		excerpt string
	}{
		{"n1", []float32{0.90, float32(math.Sqrt(1 - 0.90*0.90))}, "Soup recipe"},
		{"n2", []float32{0.50, float32(math.Sqrt(1 - 0.50*0.50))}, "Offline draft synchronization"},
		{"n3", []float32{0.24, float32(math.Sqrt(1 - 0.24*0.24))}, "Conflict resolution after airplane mode"},
	} {
		if _, err := store.DB().Exec(
			`INSERT INTO ai_search_embeddings(model_key,entry_id,chunk_idx,content_hash,excerpt,dims,vec) VALUES (?,?,0,'h',?,2,?)`,
			"env_gem::gemini-embedding-001", row.id, row.excerpt, vecBlob(row.vec),
		); err != nil {
			t.Fatal(err)
		}
	}

	hits, err := s.SemanticSearch(t.Context(), "offline sync", "")
	if err != nil {
		t.Fatal(err)
	}
	gotPaths := make([]string, len(hits))
	for i, h := range hits {
		gotPaths[i] = h.Path
	}
	if !slices.Equal(gotPaths, []string{"Rescue.md", "Sync.md"}) {
		t.Fatalf("reranked paths = %v, want [Rescue.md Sync.md]", gotPaths)
	}
	if decisionCalls.Load() != 1 {
		t.Fatalf("expected 1 decision call, got %d", decisionCalls.Load())
	}

	// Identical query hits rerankCache with 0 extra decision calls.
	hits2, err := s.SemanticSearch(t.Context(), "offline sync", "")
	if err != nil || len(hits2) != 2 || hits2[0].Path != "Rescue.md" {
		t.Fatalf("cached rerank mismatch: %+v err=%v", hits2, err)
	}
	if decisionCalls.Load() != 1 {
		t.Fatalf("expected cached rerank to avoid extra calls, got %d", decisionCalls.Load())
	}

	// Fallback when decision model errors: restores normal cosine order and semanticMinCosine cutoff (drops n3 at 0.24).
	failRerank.Store(true)
	hits3, err := s.SemanticSearch(t.Context(), "offline sync fallback", "")
	if err != nil {
		t.Fatal(err)
	}
	gotFallback := make([]string, len(hits3))
	for i, h := range hits3 {
		gotFallback[i] = h.Path
	}
	if !slices.Equal(gotFallback, []string{"Noise.md", "Sync.md"}) {
		t.Fatalf("fallback paths = %v, want [Noise.md Sync.md]", gotFallback)
	}
}

func TestClaimVerificationMarksUnsupported(t *testing.T) {
	var failDecision atomic.Bool
	var seenInput string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/models" && r.URL.Query().Get("output_modalities") == "decisions":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"data":[{"id":"typesafe/jev-1.16","architecture":{"output_modalities":["decisions"]}}]}`)
		case r.URL.Path == "/api/v1/models":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"data":[{"id":"chat-a"}]}`)
		case r.URL.Path == "/api/v1/images/models" || r.URL.Path == "/api/v1/audio/transcriptions/models":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"data":[{"id":"chat-a"}]}`)
		case r.URL.Path == "/api/alpha/decisions":
			if failDecision.Load() {
				http.Error(w, `{"error":"boom"}`, http.StatusInternalServerError)
				return
			}
			var body struct {
				State string `json:"state"`
			}
			_ = json.UnmarshalRead(r.Body, &body)
			seenInput = body.State
			w.Header().Set("Content-Type", "application/json")
			// Claim 1 supported (0.95), Claim 2 unsupported (0.10).
			io.WriteString(w, `{
				"id":"claim-check-1",
				"model":"typesafe/jev-1.16",
				"answers":{
					"claim_1":{"type":"noul","noul":0.95,"confidence":0.95},
					"claim_2":{"type":"noul","noul":0.10,"confidence":0.90}
				},
				"usage":{"input_tokens":180,"output_tokens":2,"cost":0.00025}
			}`)
		case r.URL.Path == "/api/v1/chat/completions":
			w.Header().Set("Content-Type", "text/event-stream")
			reply := `Sync keeps offline edits in IndexedDB [Sync](Sync.md "offline edits stay in IndexedDB"). ` +
				`Offline PDF OCR is guaranteed to ship in Q3 [Roadmap](Roadmap.md "explored OCR for Q3 if capacity allows"). ` +
				`Benchmarks dropped to 1ms [Bench](Sync.md "dropped to 1ms").`
			encoded, _ := json.Marshal(reply)
			fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%s},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":40,\"cost\":0.001}}\n\ndata: [DONE]\n\n", encoded)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for i, n := range []struct{ id, path, text string }{
		{"main", "Main.md", "hello"},
		{"sync", "Sync.md", "Pending offline edits stay in IndexedDB until acknowledged."},
		{"road", "Roadmap.md", "We explored OCR for Q3 if capacity allows, otherwise Q4."},
	} {
		if _, err := store.Apply(vault.Operation{
			Kind: "create", OpID: fmt.Sprintf("op-%d", i), EntityID: n.id, Path: n.path, Text: n.text, DeviceID: "test", DeviceSequence: int64(i + 1),
		}); err != nil {
			t.Fatal(err)
		}
	}

	s, err := New(Settings{
		Providers: []ProviderConfig{{Name: "or", URL: srv.URL + "/api/v1", Protocol: ProviderProtocolOpenRouter, Key: "k"}},
		MaxCalls:  4, MaxOutput: 1 << 20,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: "env_or::chat-a", Models: map[string][]string{"env_or::chat-a": {}},
		ImageModels: []string{}, DecisionModel: "env_or::typesafe/jev-1.16",
	}, 200)

	q := RunRequest{ID: "run-1", DocumentID: "main", BaseRevision: 1, Text: "hello", Hash: hashOf("hello"), Prompt: "Summarize sync and roadmap"}
	_, final := runEvents(t, mux, q)
	if final.Error != "" {
		t.Fatalf("unexpected error: %s", final.Error)
	}
	if len(final.Sources) != 3 {
		t.Fatalf("expected 3 sources, got %+v", final.Sources)
	}
	gotChecks := []SourceCheck{final.Sources[0].Check, final.Sources[1].Check, final.Sources[2].Check}
	wantChecks := []SourceCheck{SourceCheckFound, SourceCheckUnsupported, SourceCheckMissing}
	if !slices.Equal(gotChecks, wantChecks) {
		t.Fatalf("source checks = %v, want %v (input was %q)", gotChecks, wantChecks, seenInput)
	}
	if strings.Contains(seenInput, "dropped to 1ms") {
		t.Fatalf("missing quote should not be sent to claim verifier: %q", seenInput)
	}
	hasDecisionCost := slices.ContainsFunc(final.Cost, func(c ModelCost) bool {
		return c.Role == ModelRoleDecision && c.Model == "env_or::typesafe/jev-1.16" && c.Cost != nil && math.Abs(*c.Cost-0.00025) < 1e-8
	})
	if !hasDecisionCost {
		t.Fatalf("expected decision cost in final.Cost, got %+v", final.Cost)
	}

	// Failure fallback: claim verifier error leaves found citations as SourceCheckFound.
	failDecision.Store(true)
	q.ID = "run-2"
	_, final2 := runEvents(t, mux, q)
	if final2.Error != "" {
		t.Fatalf("run should succeed even if decision verifier fails: %s", final2.Error)
	}
	if final2.Sources[0].Check != SourceCheckFound || final2.Sources[1].Check != SourceCheckFound || final2.Sources[2].Check != SourceCheckMissing {
		t.Fatalf("fallback source checks = %+v", final2.Sources)
	}
}

func TestPreTurnRoutingPreservesWarmCache(t *testing.T) {
	var turnNum atomic.Int32
	var sysPrompts []string
	var userInputs []input

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/v1beta/models":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"models":[
				{"name":"models/gemini-decision-2","supportedGenerationMethods":["createDecision"]},
				{"name":"models/gemini-3.5-flash-lite","supportedGenerationMethods":["generateContent"]}
			]}`)
		case r.URL.Path == "/v1beta/decisions":
			var body struct {
				Questions map[string]any `json:"questions"`
			}
			_ = json.UnmarshalRead(r.Body, &body)
			answers := map[string]any{}
			for k := range body.Questions {
				prob := 0.05
				if turnNum.Load() == 0 && k == "skill_0" {
					prob = 0.92 // Turn 1 matches our Weekly Review skill
				}
				if turnNum.Load() == 1 && k == "topic_0" {
					prob = 0.89 // Warm Turn 2 matches an unloaded guide topic
				}
				answers[k] = map[string]any{"type": "noul", "noul": prob, "confidence": 0.9}
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.MarshalWrite(w, map[string]any{
				"id": "route-1", "model": "gemini-decision-2", "answers": answers,
				"usage": map[string]any{"total_input_tokens": 40, "total_output_tokens": 1},
			})
		case strings.HasSuffix(r.URL.Path, ":streamGenerateContent"):
			var body struct {
				SystemInstruction struct {
					Parts []struct {
						Text string `json:"text"`
					} `json:"parts"`
				} `json:"systemInstruction"`
				Contents []struct {
					Role  string `json:"role"`
					Parts []struct {
						Text string `json:"text"`
					} `json:"parts"`
				} `json:"contents"`
			}
			_ = json.UnmarshalRead(r.Body, &body)
			isChatTurn := false
			for _, c := range slices.Backward(body.Contents) {
				if c.Role == "user" && len(c.Parts) > 0 {
					var in input
					if json.Unmarshal([]byte(c.Parts[0].Text), &in) == nil && in.Instruction != "" {
						userInputs = append(userInputs, in)
						isChatTurn = true
						break
					}
				}
			}
			if isChatTurn {
				if len(body.SystemInstruction.Parts) > 0 {
					sysPrompts = append(sysPrompts, body.SystemInstruction.Parts[0].Text)
				}
				turnNum.Add(1)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, "data: {\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"Done.\"}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":50,\"candidatesTokenCount\":5}}\n\n")
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	skillText := "---\ndescription: Summarize the week's wins and open items\n---\nReview all open todos and summarize wins.\n"
	for i, op := range []vault.Operation{
		{Kind: "create", EntityID: "main", Path: "Main.md", Text: "hello"},
		{Kind: "create", EntityID: "sk-dir", Path: "Skills", FileKind: vault.KindFolder},
		{Kind: "create", EntityID: "sk-1", Path: "Skills/Weekly Review.md", Text: skillText},
	} {
		op.OpID, op.DeviceID, op.DeviceSequence = fmt.Sprintf("op-%d", i), "test", int64(i+1)
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}

	s, err := New(Settings{
		Providers: []ProviderConfig{{Name: "gem", URL: srv.URL + "/v1beta", Protocol: ProviderProtocolGemini, Key: "k"}},
		MaxCalls:  4, MaxOutput: 1 << 20,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: "env_gem::gemini-3.5-flash-lite", Models: map[string][]string{"env_gem::gemini-3.5-flash-lite": {}},
		ImageModels: []string{}, DecisionModel: "env_gem::gemini-decision-2",
	}, 200)

	// Turn 1 (cold): auto-loads Weekly Review skill.
	q1 := RunRequest{ID: "t1", ConversationID: "chat-route", DocumentID: "main", BaseRevision: 1, Text: "hello", Hash: hashOf("hello"), Prompt: "Help me wrap up Friday"}
	_, f1 := runEvents(t, mux, q1)
	if f1.Error != "" {
		t.Fatalf("turn 1 error: %s", f1.Error)
	}
	if len(userInputs) != 1 || len(userInputs[0].ActiveSkills) != 1 || !userInputs[0].ActiveSkills[0].Auto || userInputs[0].ActiveSkills[0].Path != "Skills/Weekly Review.md" {
		t.Fatalf("expected auto-loaded Weekly Review skill on turn 1, got %+v", userInputs)
	}
	hasSkillActivity := slices.ContainsFunc(f1.Activity, func(a Activity) bool {
		return a.Kind == ActivityKindSkill && a.Note == "Weekly Review · auto" && a.Path == "Skills/Weekly Review.md"
	})
	if !hasSkillActivity {
		t.Fatalf("expected auto skill activity, got %+v", f1.Activity)
	}

	// Turn 2 (warm): routes an unloaded guide topic into w.in.Guides WITHOUT mutating system prompt!
	q2 := RunRequest{ID: "t2", ConversationID: "chat-route", DocumentID: "main", BaseRevision: 1, Text: "hello", Hash: hashOf("hello"), Prompt: "Make it visual"}
	_, f2 := runEvents(t, mux, q2)
	if f2.Error != "" {
		t.Fatalf("turn 2 error: %s", f2.Error)
	}
	if len(sysPrompts) != 2 || sysPrompts[0] != sysPrompts[1] {
		t.Fatalf("warm turn mutated system prompt prefix! len0=%d len1=%d", len(sysPrompts[0]), len(sysPrompts[1]))
	}
	if len(userInputs) != 2 || len(userInputs[1].Guides) != 1 {
		t.Fatalf("expected warm turn to deliver routed guide topic in user message Guides, got %+v", userInputs[1].Guides)
	}
}

func TestScreenItemsTool(t *testing.T) {
	var round atomic.Int32
	var toolResultJSON string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/v1/models" && r.URL.Query().Get("output_modalities") == "decisions":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"data":[{"id":"typesafe/jev-1.16","architecture":{"output_modalities":["decisions"]}}]}`)
		case r.URL.Path == "/api/v1/models":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"data":[{"id":"chat-a"}]}`)
		case r.URL.Path == "/api/v1/images/models" || r.URL.Path == "/api/v1/audio/transcriptions/models":
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"data":[{"id":"chat-a"}]}`)
		case r.URL.Path == "/api/alpha/decisions":
			var body struct {
				State string `json:"state"`
			}
			_ = json.UnmarshalRead(r.Body, &body)
			yes := strings.Contains(body.State, "TODO")
			prob, score, choice := 0.08, 0.2, "low"
			if yes {
				prob, score, choice = 0.94, 1.85, "high"
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.MarshalWrite(w, map[string]any{
				"id": "sc-1", "model": "typesafe/jev-1.16",
				"answers": map[string]any{
					"has_todo": map[string]any{"type": "noul", "noul": prob, "confidence": 0.9},
					"priority": map[string]any{"type": "choice", "choice": choice, "confidence": 0.9},
					"urgency":  map[string]any{"type": "score", "score": score, "confidence": 0.9},
				},
				"usage": map[string]any{"input_tokens": 60, "output_tokens": 3, "cost": 0.0001},
			})
		case r.URL.Path == "/api/v1/chat/completions":
			var req struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
				Tools []struct {
					Function struct {
						Name string `json:"name"`
					} `json:"function"`
				} `json:"tools"`
			}
			_ = json.UnmarshalRead(r.Body, &req)
			w.Header().Set("Content-Type", "text/event-stream")
			if len(req.Tools) == 0 {
				// Parallel chat title request (entitle).
				sendChunks(w, "TODO screening")
				return
			}
			if round.Add(1) == 1 {
				hasScreen := slices.ContainsFunc(req.Tools, func(x struct {
					Function struct {
						Name string `json:"name"`
					} `json:"function"`
				}) bool {
					return x.Function.Name == "screen_items"
				})
				if !hasScreen {
					t.Errorf("screen_items should be offered when DecisionModel is set")
				}
				args := `{"purpose":"Has open action items","items":[{"path":"Alpha.md"},{"path":"Beta.md"},{"path":"Gamma.md"},{"id":"inline-1","text":"TODO: follow up with vendor"}],"questions":[{"name":"has_todo","kind":"predicate","prompt":"Does this contain an open TODO?"},{"name":"priority","kind":"choice","prompt":"Priority?","choices":["low","high"]},{"name":"urgency","kind":"score","prompt":"Urgency?","levels":["none","medium","urgent"]}]}`
				sendTool(w, "call_screen", "screen_items", args)
				return
			}
			for _, m := range slices.Backward(req.Messages) {
				if m.Role == "tool" {
					toolResultJSON = m.Content
					break
				}
			}
			sendChunks(w, "Two items have open TODOs.")
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for i, n := range []struct{ id, path, text string }{
		{"main", "Main.md", "hub"},
		{"a", "Alpha.md", "TODO: finish migration"},
		{"b", "Beta.md", "All done last week"},
		{"g", "Gamma.md", "Archive notes only"},
	} {
		if _, err := store.Apply(vault.Operation{
			Kind: "create", OpID: fmt.Sprintf("op-%d", i), EntityID: n.id, Path: n.path, Text: n.text, DeviceID: "test", DeviceSequence: int64(i + 1),
		}); err != nil {
			t.Fatal(err)
		}
	}

	s, err := New(Settings{
		Providers: []ProviderConfig{{Name: "or", URL: srv.URL + "/api/v1", Protocol: ProviderProtocolOpenRouter, Key: "k"}},
		MaxCalls:  4, MaxOutput: 1 << 20,
	}, store)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	mux := http.NewServeMux()
	s.Register(mux)

	// Without DecisionModel: screen_items must not be offered.
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: "env_or::chat-a", Models: map[string][]string{"env_or::chat-a": {}}, ImageModels: []string{},
	}, 200)
	wOff := prepared(t, s, RunRequest{ID: "off", DocumentID: "main", BaseRevision: 1, Text: "hub", Hash: hashOf("hub"), Prompt: "check"})
	if _, ok := wOff.tool(screenItems.Name); ok {
		t.Fatal("screen_items should not be offered when DecisionModel is empty")
	}

	// Enable DecisionModel and run screening tool.
	call(t, mux, "PUT", "/api/ai/models", ModelSettings{
		Model: "env_or::chat-a", Models: map[string][]string{"env_or::chat-a": {}},
		ImageModels: []string{}, DecisionModel: "env_or::typesafe/jev-1.16",
	}, 200)

	q := RunRequest{ID: "run-screen", DocumentID: "main", BaseRevision: 1, Text: "hub", Hash: hashOf("hub"), Prompt: "Screen my notes for TODOs"}
	_, final := runEvents(t, mux, q)
	if final.Error != "" {
		t.Fatalf("unexpected error: %s", final.Error)
	}
	var out struct {
		Results []screenItemResult `json:"results"`
	}
	if err := json.Unmarshal([]byte(toolResultJSON), &out); err != nil || len(out.Results) != 4 {
		t.Fatalf("unexpected tool result: %s (%v)", toolResultJSON, err)
	}
	if out.Results[0].Answers["has_todo"].Yes == nil || !*out.Results[0].Answers["has_todo"].Yes ||
		out.Results[0].Answers["priority"].Choice != "high" || out.Results[0].Answers["urgency"].Level != "urgent" {
		t.Fatalf("unexpected Alpha.md answers: %+v", out.Results[0].Answers)
	}
	if out.Results[1].Answers["has_todo"].Yes == nil || *out.Results[1].Answers["has_todo"].Yes {
		t.Fatalf("unexpected Beta.md answers: %+v", out.Results[1].Answers)
	}

	var screenAct *Activity
	for i := range final.Activity {
		if final.Activity[i].Kind == ActivityKindDecision {
			screenAct = &final.Activity[i]
		}
	}
	if screenAct == nil || screenAct.Text != "Screened 4 items for" || screenAct.Query != "Has open action items" || screenAct.Note != "2 matched" || screenAct.Screen == nil {
		t.Fatalf("unexpected decision activity: %+v", final.Activity)
	}
	if !slices.Equal(screenAct.Screen.Matched, []string{"Alpha", "inline-1"}) || !slices.Equal(screenAct.Screen.Other, []string{"Beta", "Gamma"}) {
		t.Fatalf("unexpected ScreenSummary: %+v", screenAct.Screen)
	}
	// Decision model billed for 4 item calls (+ 1 route call = 5 calls total).
	var decCost *ModelCost
	for i := range final.Cost {
		if final.Cost[i].Role == ModelRoleDecision {
			decCost = &final.Cost[i]
		}
	}
	if decCost == nil || decCost.Calls < 4 || decCost.Cost == nil || *decCost.Cost < 0.0004-1e-9 {
		t.Fatalf("expected decision model cost >= 4 calls, got %+v", final.Cost)
	}
}

func TestScreenItemsValidation(t *testing.T) {
	c := &tools.Call{}
	for name, raw := range map[string]string{
		"empty items":        `{"purpose":"test","items":[],"questions":[{"name":"q","kind":"predicate","prompt":"ok?"}]}`,
		"missing path/text":  `{"purpose":"test","items":[{"id":"x"}],"questions":[{"name":"q","kind":"predicate","prompt":"ok?"}]}`,
		"duplicate question": `{"purpose":"test","items":[{"text":"hi"}],"questions":[{"name":"q","kind":"predicate","prompt":"a?"},{"name":"q","kind":"predicate","prompt":"b?"}]}`,
		"choice needs two":   `{"purpose":"test","items":[{"text":"hi"}],"questions":[{"name":"q","kind":"choice","prompt":"a?","choices":["only"]}]}`,
		"score needs two":    `{"purpose":"test","items":[{"text":"hi"}],"questions":[{"name":"q","kind":"score","prompt":"a?","levels":["only"]}]}`,
		"bad kind":           `{"purpose":"test","items":[{"text":"hi"}],"questions":[{"name":"q","kind":"box","prompt":"a?"}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := screenItems.Run(c, []byte(raw)); err == nil {
				t.Fatalf("expected validation error for %s", name)
			}
		})
	}
}
