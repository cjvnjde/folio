package ai

import (
	"bytes"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"

	"folio/internal/vault"
)

func TestPlanDoesNotWriteAndHistoryNeedsBrowserOutcome(t *testing.T) {
	_, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if in.Instruction == "follow up" {
			if len(in.History) != 2 || !strings.Contains(in.History[1].Text, "skipped") {
				t.Errorf("wrong history: %v", in.History)
			}
			sendChunks(w, "ok")
			return
		}
		switch len(in.Messages) {
		case 2:
			sendTool(w, "find", "search_vault", `{"query":"not attached"}`)
		case 4:
			if !strings.Contains(in.Messages[3].Content, "Other.md") {
				t.Error("missing result")
			}
			sendTool(w, "read", "read_note", `{"path":"Other.md"}`)
		case 6:
			if !strings.Contains(in.Messages[5].Content, "not attached") {
				t.Error("missing note")
			}
			sendTool(w, "finish", "update_vault", `{"reply":"Updated files","edits":[{"regionId":"note-1","expected":"attached","replacement":"here"}],"files":[{"kind":"create_note","path":"Folder/New.md","text":"new"},{"kind":"move","path":"Other.md","to":"Folder/Moved.md"}]}`)
		default:
			t.Error("unexpected round")
		}
	})
	q := snapshot("plan", "one two")
	q.ConversationID = "conversation"
	_, done := runEvents(t, mux, q)
	if done.Error != "" || len(done.Actions) != 3 || done.Actions[0].Entry.ID != "other" || done.Actions[0].Edits[0].From != 4 {
		t.Fatal(done)
	}
	if doc, _ := store.Read("other"); doc.Text != "not attached" || doc.Path != "Other.md" {
		t.Fatal("server wrote the proposal")
	}
	get := func() string { return string(call(t, mux, "GET", "/api/files/main/chat", nil, 200)) }
	if !strings.Contains(get(), "unconfirmed") || strings.Contains(get(), "Updated files") {
		t.Fatal(get())
	}
	path := "/api/ai/runs/plan/outcome"
	for _, tc := range []struct {
		label string
		want  int
	}{{"bad", 400}, {"skipped", 200}, {"skipped", 200}, {"applied", 409}} {
		call(t, mux, "PUT", path, map[string]string{"outcome": tc.label}, tc.want)
	}
	if !strings.Contains(get(), "skipped") || strings.Contains(get(), "Updated files") {
		t.Fatal(get())
	}
	q.ID = "follow"
	q.Prompt = "follow up"
	if _, done = runEvents(t, mux, q); done.Reply != "ok" {
		t.Fatal(done)
	}
}

func TestWorkspaceRejectsStaleUnknownAndOverwritingActions(t *testing.T) {
	s, store, _ := fixture(t, func(http.ResponseWriter, *http.Request, providerInput) { t.Error("unexpected provider call") })
	w, err := s.prepare(snapshot("plan", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	for _, args := range []string{
		`{"files":[{"kind":"move","path":"Extra.md","to":"Main.md"}]}`,
		`{"files":[{"kind":"create_note","path":"../x.md","text":""}]}`,
		`{"files":[{"kind":"delete","path":"Other.md"}]}`,
		`{"edits":[{"regionId":"note-1","expected":"not","replacement":"already"}]}`,
	} {
		if _, err = w.plan(strings.Replace(args, "{", `{"reply":"ok",`, 1)); err == nil {
			t.Error(args)
		}
	}
	var call toolCall
	call.Function.Name = "read_note"
	call.Function.Arguments = `{"path":"Other.md"}`
	if _, err = w.lookup(call); err != nil {
		t.Fatal(err)
	}
	if _, err = store.Apply(vault.Operation{Kind: "edit", OpID: "other-edit", EntityID: "other", DeviceID: "test", DeviceSequence: 4, BaseRevision: 1, Text: "changed"}); err != nil {
		t.Fatal(err)
	}
	if _, err = w.plan(`{"reply":"ok","edits":[{"regionId":"note-1","expected":"not","replacement":"now"}]}`); err != errSnapshot {
		t.Fatal(err)
	}
}

func TestPlanReservesImplicitParentsAndMovedChildren(t *testing.T) {
	s, store, _ := fixture(t, nil)
	_, err := store.Apply(vault.Operation{Kind: "create", OpID: "child", EntityID: "nested", Path: "Notes/Child.md", DeviceID: "test", DeviceSequence: 4})
	if err != nil {
		t.Fatal(err)
	}
	w, err := s.prepare(snapshot("plan", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	attempt := func(files string) (RunEvent, error) {
		return w.plan(`{"reply":"ok","files":[` + files + `]}`)
	}
	const rename = `{"kind":"move","path":"Notes","to":"Archive"},`
	for _, files := range []string{
		`{"kind":"create_note","path":"New/File.md","text":""},{"kind":"create_folder","path":"New"}`,
		rename + `{"kind":"create_note","path":"Archive/Child.md","text":""}`,
		rename + `{"kind":"move","path":"Extra.md","to":"Archive/Child.md"}`,
	} {
		if _, err := attempt(files); err != errPatch {
			t.Errorf("accepted a collision: %s (%v)", files, err)
		}
	}
	out, err := attempt(rename + `{"kind":"move","path":"Notes/Child.md","to":"Archive/Renamed.md"}`)
	if err != nil || len(out.Actions) != 2 || out.Actions[1].Entry.ID != "nested" {
		t.Fatal(out, err)
	}
}

func TestWebToolsAndOutboundBoundaries(t *testing.T) {
	for _, ip := range []string{"127.0.0.1", "10.0.0.2", "::1", "100.64.0.1", "169.254.169.254", "fd00::1", "::ffff:192.168.0.1", "64:ff9b::a00:1", "224.1.1.1", "2001:db8::1"} {
		if publicIP(netip.MustParseAddr(ip)) {
			t.Error(ip)
		}
	}
	for _, raw := range []string{"file:///etc/hosts", "https://user@site.test/", "https://example.com:8080"} {
		u, _ := url.Parse(raw)
		if webURL(u) {
			t.Error(raw)
		}
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("q") != "test + term" || r.URL.Query().Get("format") != "json" || r.Header.Get("X-Subscription-Token") != "" {
			t.Error("wrong search request")
		}
		w.Write([]byte(`{"results":[{"title":"Result","url":"https://example.org/","content":"text"},{"url":"file:///tmp"}]}`))
	}))
	defer server.Close()
	a := configuredWeb()
	a.endpoint = server.URL
	a.key = "never send to custom server"
	result, err := a.find(t.Context(), "test + term")
	b, _ := json.Marshal(result)
	if err != nil || !bytes.Contains(b, []byte("example.org")) || bytes.Contains(b, []byte("/tmp")) {
		t.Fatalf("%s %v", b, err)
	}
	if _, err = a.open(t.Context(), "http://127.0.0.1"); err == nil {
		t.Error("allowed loopback")
	}
	if got := pageText([]byte("<html><style>x</style><h1>Headline</h1><script>no</script><p>A &amp; B</p></html>")); strings.TrimSpace(got) != "Headline\nA & B" {
		t.Error(got)
	}
}

func TestPagesInAnyEncoding(t *testing.T) {
	const cyrillic, japanese = "\xcf\xf0\xe8\xe2\xb3\xf2, \xf1\xe2\xb3\xf2", "\x1b$B$3$s$K$A$O\x1b(B"
	late := strings.Repeat("plain ", 300)
	a := configuredWeb()
	for _, tc := range []struct{ contentType, body, want string }{
		{"text/html; charset=windows-1251", "<p>" + cyrillic, "Привіт, світ"},
		{"text/html", `<meta charset="windows-1251"><p>` + cyrillic, "Привіт, світ"},
		{"text/plain; charset=windows-1251", cyrillic, "Привіт, світ"},
		{"text/html; charset=iso-2022-jp", "<p>" + japanese, "こんにちは"},
		{"text/html; charset=utf-8", "<p>Привіт", "Привіт"},
		{"text/html", "<p>" + late + "Привіт", "Привіт"},
		{"text/plain", "caf\xe9", "café"},
		{"text/plain", strings.Repeat("Привіт ", 200000), "Привіт"},
	} {
		a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {tc.contentType}}, Body: io.NopCloser(strings.NewReader(tc.body)), Request: r}, nil
		})
		page, err := a.open(t.Context(), "https://source.example/")
		data, _ := json.Marshal(page)
		if err != nil || !strings.Contains(string(data), tc.want) || strings.Contains(string(data), "�") {
			t.Errorf("%s %.40q: %.80s %v", tc.contentType, tc.body, data, err)
		}
	}
}

func TestPageTextSkipsNestedDrawings(t *testing.T) {
	got := pageText([]byte("<svg><svg></svg><text>icon</text></svg><template><template>a</template>b</template><p>body</p>"))
	if strings.TrimSpace(got) != "body" {
		t.Error(got)
	}
}

type mockTransport func(*http.Request) (*http.Response, error)

func (m mockTransport) RoundTrip(r *http.Request) (*http.Response, error) { return m(r) }

func TestProviderResearchUsesSearchAndPageText(t *testing.T) {
	s, _, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch len(in.Messages) {
		case 2:
			sendTool(w, "find", "web_search", `{"query":"example news"}`)
		case 4:
			if !strings.Contains(in.Messages[3].Content, "https://source.example/story") {
				t.Error("search result missing")
			}
			sendTool(w, "open", "open_url", `{"url":"https://source.example/story"}`)
		case 6:
			if !strings.Contains(in.Messages[5].Content, "source text") || strings.Contains(in.Messages[5].Content, "script text") {
				t.Error("unexpected web result")
			}
			sendChunks(w, "[Story](https://source.example/story)")
		default:
			t.Error("unexpected round")
		}
	})
	s.web.endpoint = ""
	s.web.key = "mock"
	s.web.search.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "api.search.brave.com" || r.URL.Query().Get("q") != "example news" || r.Header.Get("X-Subscription-Token") != "mock" {
			t.Error("search API configuration")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"web":{"results":[{"title":"Story","url":"https://source.example/story","description":"news"}]}}`)), Request: r}, nil
	})
	s.web.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Host != "source.example" || r.Header.Get("X-Subscription-Token") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected headers")
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}}, Body: io.NopCloser(strings.NewReader("<h1>source text</h1><script>script text</script>")), Request: r}, nil
	})
	_, done := runEvents(t, mux, snapshot("research", "one two"))
	if done.Error != "" || done.Reply != "[Story](https://source.example/story)" {
		t.Fatal(done)
	}
}

func TestSearchVaultListsTheBestMatchFirst(t *testing.T) {
	s, store, _ := fixture(t, nil)
	notes := map[string]string{"Zoo.md": "The budget is final"}
	for i := range 22 {
		notes[fmt.Sprintf("Bird %02d.md", i)] = "Take the budgie outside"
	}
	addNotes(t, store, notes)
	w, err := s.prepare(snapshot("search", "one two"))
	if err != nil {
		t.Fatal(err)
	}
	w.ctx = t.Context()
	var found []string
	args := `{"query":"budget"}`
	for args != "" {
		var search toolCall
		search.Function.Name, search.Function.Arguments = "search_vault", args
		result, err := w.lookup(search)
		if err != nil {
			t.Fatal(err)
		}
		data, _ := json.Marshal(result)
		var page struct {
			Matches []struct{ Path, Kind, Excerpt string }
			Next    jsontext.Value
		}
		if err := json.Unmarshal(data, &page, json.MatchCaseInsensitiveNames(true)); err != nil {
			t.Fatal(err)
		}
		for _, m := range page.Matches {
			if m.Kind != "note" || !strings.Contains(m.Excerpt, "budg") {
				t.Errorf("missing kind or excerpt: %+v", m)
			}
			found = append(found, m.Path)
		}
		args = string(page.Next)
	}
	if len(found) != 23 || found[0] != "Zoo.md" {
		t.Fatalf("lost the ranking or a page: %v", found)
	}
}
