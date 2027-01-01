package bridge

import (
	"context"
	"io"
	"slices"
	"strings"
	"testing"
	"time"

	"folio/internal/tools"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// browser answers every call for a canvas like an open page would.
func (w workspace) browser(t *testing.T, answer func(tools.CanvasCall) tools.CanvasResult) {
	t.Helper()
	calls, leave := w.screens.Watch()
	t.Cleanup(leave)
	go func() {
		for {
			select {
			case call := <-calls:
				w.screens.Answer(call.ID, answer(call))
			case <-t.Context().Done():
				return
			}
		}
	}()
}

func TestAgentsDrawWithAnOpenBrowser(t *testing.T) {
	w := newWorkspace(t)
	editor := w.client(t, "editor")
	draw := fields{"name": "Trip plan", "note": "Shared/note.md", "add": []fields{{"id": "a", "kind": "rect"}}, "idempotencyKey": "draw"}
	call(t, editor, "edit_canvas", draw, "no_browser")

	const drawn, changed = `{"type":"excalidraw","elements":[1]}`, `{"type":"excalidraw","elements":[1,2]}`
	w.browser(t, func(call tools.CanvasCall) tools.CanvasResult {
		switch {
		case !call.Saved:
			return tools.CanvasResult{Error: "Asked for what the browser has not saved."}
		case call.All:
			return tools.CanvasResult{Shapes: []tools.Shape{{ID: "a"}, {ID: "b"}}}
		case call.Entry == nil:
			return tools.CanvasResult{File: drawn, Shapes: []tools.Shape{{ID: "a"}}}
		case len(call.Edits[0].Remove) > 0:
			return tools.CanvasResult{Error: "There is no shape x."}
		}
		return tools.CanvasResult{File: changed, Shapes: []tools.Shape{{ID: "b"}}, Problems: []string{"b covers a"}}
	})
	made := call(t, editor, "edit_canvas", draw, "")
	name, _ := made["path"].(string)
	if name != "Shared/assets/Trip plan.excalidraw" || !strings.HasPrefix(made["embed"].(string), "![") {
		t.Fatalf("got %v", made)
	}
	if again := call(t, editor, "edit_canvas", draw, ""); again["id"] != made["id"] {
		t.Fatalf("a repeated call drew another canvas: %v", again)
	}
	if got := w.content(t, name); got != drawn {
		t.Fatalf("saved %s", got)
	}

	edit := changing(made["revision"], "more", fields{"id": name, "add": []fields{{"id": "b", "kind": "rect"}}})
	if out := call(t, editor, "edit_canvas", edit, ""); len(out["problems"].([]any)) != 1 {
		t.Fatalf("got %v", out)
	}
	if got := w.content(t, name); got != changed {
		t.Fatalf("saved %s", got)
	}
	edit["idempotencyKey"] = "late"
	call(t, editor, "edit_canvas", edit, "stale_revision")
	wrong := changing(2, "wrong", fields{"id": name, "remove": []string{"x"}})
	call(t, editor, "edit_canvas", wrong, "invalid_shape")
	if got := w.content(t, name); got != changed {
		t.Fatalf("a failed call saved %s", got)
	}

	reader := w.client(t, "reader")
	if out := call(t, reader, "read_canvas", fields{"id": name}, ""); len(out["shapes"].([]any)) != 2 {
		t.Fatalf("got %v", out)
	}
	call(t, reader, "edit_canvas", wrong, "insufficient_scope")
	call(t, reader, "read_canvas", fields{"id": "Shared/note.md"}, "not_found")
}

func TestNewCanvasStaysInTheFolderOfAnAgent(t *testing.T) {
	w := newWorkspace(t, func(c *Config) { c.Attachments = "Files" })
	w.browser(t, func(tools.CanvasCall) tools.CanvasResult {
		return tools.CanvasResult{File: `{"type":"excalidraw","elements":[1]}`, Shapes: []tools.Shape{{ID: "a"}}}
	})
	draw := func(key string) fields {
		return fields{"name": "Plan " + key, "note": "Shared/note.md", "add": []fields{{"id": "a", "kind": "rect"}}, "idempotencyKey": key}
	}
	// The folder for all attachments is not one that this agent may write to.
	if made := call(t, w.client(t, "editor"), "edit_canvas", draw("limited"), ""); made["path"] != "Shared/assets/Plan limited.excalidraw" {
		t.Errorf("got %v", made["path"])
	}
	if made := call(t, w.client(t, "operator"), "edit_canvas", draw("whole"), ""); made["path"] != "Files/Plan whole.excalidraw" {
		t.Errorf("got %v", made["path"])
	}
}

func (w workspace) content(t *testing.T, path string) string {
	t.Helper()
	tree, _ := w.store.Tree()
	for _, e := range tree {
		if e.Path != path {
			continue
		}
		f, _, err := w.store.Asset(e.ID)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		data, err := io.ReadAll(f)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	t.Fatalf("no file at %s", path)
	return ""
}

func TestTheWebNeedsItsOwnScope(t *testing.T) {
	w := newWorkspace(t)
	page := fields{"url": "https://example.org/"}
	for _, token := range []string{"reader", "editor", "operator"} {
		call(t, w.client(t, token), "open_url", page, "insufficient_scope")
	}
}

func TestTheListOfToolsFollowsTheSearchSettings(t *testing.T) {
	web := tools.NewWebAccess(tools.WebConfig{})
	w := newWorkspace(t, func(c *Config) {
		c.WebAccess = web
		c.Grants = `[{"tokenSha256":"` + digest("researcher") + `","scopes":["read","web"]}]`
	})
	client := w.client(t, "researcher")
	searches := func() (names []string) {
		t.Helper()
		for tool, err := range client.Tools(t.Context(), nil) {
			if err != nil {
				t.Fatal(err)
			}
			if tool.Name == "web_search" || tool.Name == "search_papers" {
				names = append(names, tool.Name)
			}
		}
		return names
	}
	query := fields{"query": "tides"}
	if got := searches(); !slices.Equal(got, []string{"search_papers"}) {
		t.Fatal(got)
	}
	call(t, client, "web_search", query, "unavailable")

	web.ConfigureSearch(tools.DynamicSearchConfig{Backend: "tavily", Key: "key", PapersDisabled: true})
	if got := searches(); !slices.Equal(got, []string{"web_search"}) {
		t.Fatal(got)
	}
	call(t, client, "search_papers", query, "unavailable")
}

// An agent over stdio hears of a change too, and its own tool stays.
func TestTheLocalProgramFollowsTheListOfTools(t *testing.T) {
	web := tools.NewWebAccess(tools.WebConfig{})
	w := newWorkspace(t, func(c *Config) {
		c.WebAccess = web
		c.Grants = `[{"tokenSha256":"` + digest("researcher") + `","scopes":["read","web"]}]`
	})
	clientSide, serverSide := mcp.NewInMemoryTransports()
	proxy := mcp.NewServer(implementation, &mcp.ServerOptions{Capabilities: capabilities})
	proxy.AddTool(&mcp.Tool{Name: "import_asset", InputSchema: map[string]any{"type": "object"}}, nil)
	forwarded := forwardedTools{proxy: proxy, upstream: w.client(t, "researcher")}
	if err := forwarded.refresh(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err := proxy.Connect(t.Context(), serverSide, nil); err != nil {
		t.Fatal(err)
	}
	heard := make(chan struct{}, 8)
	client, err := mcp.NewClient(implementation, &mcp.ClientOptions{
		ToolListChangedHandler: func(context.Context, *mcp.ToolListChangedRequest) { heard <- struct{}{} },
	}).Connect(t.Context(), clientSide, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	has := func(want ...string) {
		t.Helper()
		var got []string
		for tool, err := range client.Tools(t.Context(), nil) {
			if err != nil {
				t.Fatal(err)
			}
			if slices.Contains([]string{"web_search", "search_papers", "import_asset"}, tool.Name) {
				got = append(got, tool.Name)
			}
		}
		if slices.Sort(got); !slices.Equal(got, want) {
			t.Fatalf("%q", got)
		}
	}
	has("import_asset", "search_papers")

	web.ConfigureSearch(tools.DynamicSearchConfig{Backend: "tavily", Key: "key", PapersDisabled: true})
	go forwarded.follow(t.Context(), time.Millisecond)
	select {
	case <-heard:
	case <-time.After(10 * time.Second):
		t.Fatal("nothing told the agent")
	}
	has("import_asset", "web_search")

	// A list that is asked for is never older than the settings.
	forwarded.forward()
	web.ConfigureSearch(tools.DynamicSearchConfig{Backend: "tavily", Key: "key"})
	has("import_asset", "search_papers", "web_search")
}

func TestTheGuideAndPathsWorkForEveryAgent(t *testing.T) {
	w := newWorkspace(t)
	for _, token := range []string{"reader", "commenter", "unrestricted"} {
		if out := call(t, w.client(t, token), "guide", fields{"topic": "canvas"}, ""); len(out) == 0 {
			t.Fatalf("%s got no guide", token)
		}
		if out := call(t, w.client(t, token), "help", fields{"page": "agents/connect"}, ""); out["title"] != "Connect an agent" {
			t.Fatalf("%s got no docs: %v", token, out)
		}
	}
	reader := w.client(t, "reader")
	note := w.entries["Shared/note.md"]
	for _, ref := range []string{note.ID, note.Path} {
		if doc := call(t, reader, "read", fields{"id": ref}, ""); doc["text"] != "needle one" {
			t.Fatalf("%s: got %v", ref, doc)
		}
	}
	call(t, reader, "read", fields{"id": "Shared2/hidden.md"}, "not_found")
}
