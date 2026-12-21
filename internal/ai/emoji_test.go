package ai

import (
	"encoding/json/v2"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestEmojiSuggestions(t *testing.T) {
	calls := 0
	s, _, mux := providerFixture(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		var q completionRequest
		if r.URL.Path != "/v1/chat/completions" || json.UnmarshalRead(r.Body, &q) != nil || q.Model != "synthetic-model" ||
			q.ReasoningEffort != "low" || len(q.Messages) != 2 || q.Messages[0].Content != emojiPolicy || q.Messages[1].Content != "Garden plans" {
			t.Error("unexpected emoji request")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"🌱 🪴, plant 🌱 1️⃣ 👩🏽‍🌾 🇺🇦 :seedling:"},"finish_reason":"stop"}]}`)
	})
	got := string(call(t, mux, "POST", "/api/ai/emoji", map[string]string{"query": "  Garden plans "}, 200))
	if got != `{"emoji":["🌱","🪴","1️⃣","👩🏽‍🌾","🇺🇦"]}` {
		t.Error(got)
	}
	for _, body := range []map[string]string{{"query": " "}, {"query": strings.Repeat("a", 201)}, {"query": "a\x00b"}, {"query": "a", "page": "Main"}} {
		call(t, mux, "POST", "/api/ai/emoji", body, 400)
	}
	s.config.Configured = false
	call(t, mux, "POST", "/api/ai/emoji", map[string]string{"query": "Garden"}, 503)
	if calls != 1 {
		t.Fatalf("invalid requests reached the provider: %d", calls)
	}
}

func TestEmojiList(t *testing.T) {
	for content, want := range map[string]string{
		"":              "",
		"Sure! 🚀":       "🚀",
		"⭐,✨,⭐":         "⭐ ✨",
		"#️⃣ ❤️ ☺ a🙂 ✔": "#️⃣ ❤️ ☺ ✔",
		strings.Repeat("🙂 ", 3) + strings.Repeat("x", 70): "🙂",
	} {
		if got := strings.Join(emojiList(content), " "); got != want {
			t.Errorf("%q: got %q, want %q", content, got, want)
		}
	}
}
