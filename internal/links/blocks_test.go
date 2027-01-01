package links

import (
	"strings"
	"testing"
)

func TestBlockAt(t *testing.T) {
	cases := []struct {
		name       string
		doc        string
		quote      string
		wantKind   string
		wantCols   int
		wantShape  bool
		wantLayout string
		wantMiss   bool
	}{
		{
			name:      "wikilink picture",
			doc:       "Hello\n\n![[photo.png]]\n\nEnd",
			quote:     "![[photo.png]]",
			wantKind:  "embed",
			wantShape: true,
		},
		{
			name:      "markdown picture",
			doc:       "![alt](a/b.jpg)",
			quote:     "![alt](a/b.jpg)",
			wantKind:  "embed",
			wantShape: true,
		},
		{
			name:     "pdf embed",
			doc:      "![[report.pdf]]",
			quote:    "![[report.pdf]]",
			wantKind: "embed",
		},
		{
			name:     "audio embed not resizable",
			doc:      "![[voice.m4a]]",
			quote:    "![[voice.m4a]]",
			wantMiss: true,
		},
		{
			name:     "gallery row",
			doc:      "Intro\n\n![[a.png]] ![[b.png]]\n\nEnd",
			quote:    "![[a.png]]",
			wantKind: "gallery",
		},
		{
			name:     "gallery with list marker",
			doc:      "- ![[a.png]] ![[b.png]]",
			quote:    "![[b.png]]",
			wantKind: "gallery",
		},
		{
			name:     "table",
			doc:      "Intro\n\n| City | Temp |\n| --- | --- |\n| Rome | 22 |\n| Oslo | 12 |\n\nEnd",
			quote:    "| City | Temp |",
			wantKind: "table",
			wantCols: 2,
		},
		{
			name:      "mermaid diagram",
			doc:       "```mermaid\ngraph TD\n  A --> B\n```",
			quote:     "A --> B",
			wantKind:  "mermaid",
			wantShape: true,
		},
		{
			name:     "unclosed mermaid not drawn",
			doc:      "```mermaid\ngraph TD\n  A --> B",
			quote:    "A --> B",
			wantMiss: true,
		},
		{
			name:       "folio-view default table",
			doc:        "```folio-view\nsource: notes\n```",
			quote:      "source: notes",
			wantKind:   "view",
			wantLayout: "table",
		},
		{
			name:       "folio-view board",
			doc:        "```folio-view\nsource: notes\nlayout: board\n```",
			quote:      "layout: board",
			wantKind:   "view",
			wantLayout: "board",
		},
		{
			name:     "folio-chart",
			doc:      "```folio-chart\ntype: bar\n```",
			quote:    "type: bar",
			wantKind: "chart",
		},
		{
			name:     "html-embed interactive",
			doc:      "```html-embed\n<div>Hi</div>\n```",
			quote:    "<div>Hi</div>",
			wantKind: "interactive",
		},
		{
			name:     "plain code block not resizable",
			doc:      "```go\nfmt.Println()\n```",
			quote:    "fmt.Println()",
			wantMiss: true,
		},
		{
			name:     "block math",
			doc:      "$$\nx^2 + y^2 = z^2\n$$",
			quote:    "x^2 + y^2 = z^2",
			wantKind: "math",
		},
		{
			name:     "inline display math",
			doc:      "See $$a + b$$ here",
			quote:    "a + b",
			wantKind: "math",
		},
		{
			name:     "srcdoc iframe",
			doc:      "<iframe srcdoc=\"<p>hi</p>\"></iframe>",
			quote:    "hi",
			wantKind: "srcdoc",
		},
		{
			name:      "html block img",
			doc:       "<img src=\"pic.png\">",
			quote:     "<img src=\"pic.png\">",
			wantKind:  "html",
			wantShape: true,
		},
		{
			name:      "inline html img",
			doc:       "Look <img src=\"pic.png\"> here",
			quote:     "<img src=\"pic.png\">",
			wantKind:  "html",
			wantShape: true,
		},
		{
			name:     "details block not resizable",
			doc:      "<details>\n<summary>More</summary>\n\nHi\n</details>",
			quote:    "<details>",
			wantMiss: true,
		},
		{
			name:     "plain paragraph not resizable",
			doc:      "Just some plain text.",
			quote:    "plain text",
			wantMiss: true,
		},
		{
			name:      "CRLF line endings",
			doc:       "---\r\ntitle: Test\r\n---\r\n\r\n![[photo.png]]\r\n",
			quote:     "![[photo.png]]",
			wantKind:  "embed",
			wantShape: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			at := strings.Index(tc.doc, tc.quote)
			if at < 0 {
				t.Fatalf("quote %q not in doc", tc.quote)
			}
			got, ok := BlockAt(tc.doc, at, at+len(tc.quote))
			if tc.wantMiss {
				if ok {
					t.Fatalf("got block %+v, want none", got)
				}
				return
			}
			if !ok {
				t.Fatalf("no block found for %q", tc.quote)
			}
			if got.Kind != tc.wantKind {
				t.Errorf("kind = %q, want %q", got.Kind, tc.wantKind)
			}
			if tc.wantCols > 0 && got.Columns != tc.wantCols {
				t.Errorf("columns = %d, want %d", got.Columns, tc.wantCols)
			}
			if got.HasShape != tc.wantShape {
				t.Errorf("hasShape = %v, want %v", got.HasShape, tc.wantShape)
			}
			if tc.wantLayout != "" && got.ViewLayout != tc.wantLayout {
				t.Errorf("viewLayout = %q, want %q", got.ViewLayout, tc.wantLayout)
			}
		})
	}
}
