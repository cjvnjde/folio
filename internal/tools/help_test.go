package tools

import (
	"io/fs"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestHelpHasEveryPage(t *testing.T) {
	var want []string
	err := fs.WalkDir(os.DirFS("../../docs"), ".", func(name string, _ fs.DirEntry, err error) error {
		if page, ok := strings.CutSuffix(name, ".md"); ok && page != "index" {
			want = append(want, page)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := help.Run(&Call{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, page := range got["pages"].([]helpPage) {
		names = append(names, page.Name)
		if page.Description == "" || page.title == "" {
			t.Errorf("%s needs a title and a description", page.Name)
		}
		// A run of the assistant may read 64 KiB in all.
		if text := page.markdown(); len(text) == 0 || len(text) > 16<<10 {
			t.Errorf("%s: a text of %d bytes", page.Name, len(text))
		}
	}
	if !slices.Equal(names, want) {
		t.Errorf("got %q, want %q", names, want)
	}
}

func TestHelpOnAPage(t *testing.T) {
	for _, name := range []string{"ai/chat", "ai/chat.md", website + "ai/chat/", website + "ai/chat/#undo"} {
		got, err := help.Run(&Call{}, []byte(`{"page":"`+name+`"}`))
		if err != nil || got["page"] != "ai/chat" || got["title"] != "Page chat" || got["url"] != website+"ai/chat/" {
			t.Errorf("%s: %v %v", name, got, err)
		}
	}
	for _, args := range []string{`{"page":"ai/cooking"}`, `{"page":"../README"}`, `{"page":"index"}`} {
		if _, err := help.Run(&Call{}, []byte(args)); err == nil {
			t.Errorf("found %s", args)
		}
	}
}

func TestHelpWithoutPicturesAndWithLinksToTheWebsite(t *testing.T) {
	page := helpPage{Name: "ai/chat", text: "\n\nAsk.\n\n![A chat](../images/chat.webp)\n\nSee [prompts](saved-prompts.md), [tables](../write/tables.md#make-a-live-chart), " +
		"[a site](https://example.com/a.md), [an example](note.md) and `![Lake](assets/lake.png)`.\n"}
	want := "Ask.\n\nSee [prompts](" + website + "ai/saved-prompts/), [tables](" + website + "write/tables/#make-a-live-chart), " +
		"[a site](https://example.com/a.md), [an example](note.md) and `![Lake](assets/lake.png)`."
	if got := page.markdown(); got != want {
		t.Errorf("got %s", got)
	}
}
