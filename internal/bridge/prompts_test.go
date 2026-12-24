package bridge

import (
	"slices"
	"testing"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestSavedPromptsAreCommandsWithinTheGrant(t *testing.T) {
	w := newWorkspace(t)
	add := func(path, text string) {
		t.Helper()
		id := digest(path)[:32]
		if _, err := w.store.Apply(vault.Operation{Kind: "create", EntityID: id, Path: path, Text: text, DeviceID: "test-" + id, DeviceSequence: 1, OpID: "add-" + id}); err != nil {
			t.Fatal(path, err)
		}
	}
	list := func(c *mcp.ClientSession) []*mcp.Prompt {
		t.Helper()
		if c.InitializeResult().Capabilities.Prompts == nil {
			t.Error("the server doesn't tell that it has prompts")
		}
		var found []*mcp.Prompt
		for p, err := range c.Prompts(t.Context(), nil) {
			if err != nil {
				t.Fatal(err)
			}
			found = append(found, p)
		}
		return found
	}
	operator := w.client(t, "operator")
	if got := list(operator); len(got) != 0 {
		t.Fatal(got)
	}
	add("Prompts/Work/Trip plan.md", "---\ndescription: For a weekend\n---\nPlan a weekend in {{Where to?}}.")
	add("Shared/Prompts/Mine.md", "Not a prompt")

	check := func(c *mcp.ClientSession) {
		t.Helper()
		got := list(c)
		if len(got) != 1 || got[0].Name != "Work/Trip plan" || got[0].Title != "Trip plan" || got[0].Description != "For a weekend" ||
			len(got[0].Arguments) != 1 || got[0].Arguments[0].Name != "Where to?" || got[0].Arguments[0].Required {
			t.Fatalf("%+v", got)
		}
		for value, want := range map[string]string{"Porto": "Plan a weekend in Porto.", "": "Plan a weekend in {{Where to?}}."} {
			answer, err := c.GetPrompt(t.Context(), &mcp.GetPromptParams{Name: "Work/Trip plan", Arguments: map[string]string{"Where to?": value}})
			if err != nil {
				t.Fatal(err)
			}
			if text := answer.Messages[0].Content.(*mcp.TextContent).Text; answer.Messages[0].Role != "user" || text != want {
				t.Error(text)
			}
		}
		if _, err := c.GetPrompt(t.Context(), &mcp.GetPromptParams{Name: "Trip plan"}); err == nil {
			t.Error("found a prompt by a part of its name")
		}
	}
	check(operator)

	// Another folder, or no permission to read.
	for _, name := range []string{"reader", "commenter", "unrestricted"} {
		c := w.client(t, name)
		if got := list(c); len(got) != 0 {
			t.Errorf("%s sees %+v", name, got[0])
		}
		if _, err := c.GetPrompt(t.Context(), &mcp.GetPromptParams{Name: "Work/Trip plan"}); err == nil {
			t.Errorf("%s got the text", name)
		}
	}

	// The stdio proxy relays the same view, and keeps the tools beside it.
	clientSide, serverSide := mcp.NewInMemoryTransports()
	proxy := mcp.NewServer(implementation, &mcp.ServerOptions{Capabilities: capabilities})
	forwardPrompts(proxy, operator)
	if _, err := proxy.Connect(t.Context(), serverSide, nil); err != nil {
		t.Fatal(err)
	}
	relayed, err := mcp.NewClient(implementation, nil).Connect(t.Context(), clientSide, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer relayed.Close()
	check(relayed)
	if tools, err := operator.ListTools(t.Context(), nil); err != nil || !slices.ContainsFunc(tools.Tools, func(t *mcp.Tool) bool { return t.Name == "create_note" }) {
		t.Error(tools, err)
	}
}
