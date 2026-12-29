package ai

import (
	"encoding/json/v2"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/offset"
	"folio/internal/tools"
)

// A size is no part of the Markdown. Only an open page can tell which blocks there are and
// how large they show, so no MCP client can change one.
var resizeBlock = tools.DefineWith(tools.Tool{
	Name:        "resize_block",
	Description: "Change how large a picture, table, diagram, view, embed, HTML preview or formula of the open page is shown. The Markdown stays the same. For the full page width use fullWidth alone. For a picture or diagram set only one side. A row of pictures takes only a height, a view only a width, a board both. Use pixels, or widthScale and heightScale, where 1.25 is 25% larger. Tables also take equalColumns or columnWidths. For the usual size use reset alone. Quote the text with your edits in it.",
	Activity:    "Changing a size…", Did: "Changed a size in", Needs: []tools.Scope{tools.Write}, Changes: true,
}, resizeSchema(), func(c *tools.Call, in resizeArgs) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok {
		return nil, problem("unsupported", "Sizes can only be changed in the app.")
	}
	return r.resize(c, in)
})

type resizeArgs struct {
	Expected string `json:"expectedText"`
	From     *int   `json:"from"`
	BlockLayout
}

func resizeSchema() *jsonschema.Schema {
	var s jsonschema.Schema
	if err := json.Unmarshal([]byte(`{"type":"object","additionalProperties":false,"required":["expectedText"],"properties":{
  "expectedText":{"type":"string","description":"Exact text inside the block, which is there once, or give from. For a picture its whole Markdown."},
  "from":{"type":"integer","description":"Take the first place at or after this offset, for text that is there more than once."},
  "equalColumns":{"type":"boolean"},
  "columnWidths":{"type":"array","maxItems":256,"items":{"type":"integer","minimum":64,"maximum":4096},"description":"Pixels"},
  `+layoutProperties+`
}}`), &s); err != nil {
		panic(err)
	}
	return &s
}

// newSize is one that a block of the page gets.
type newSize struct {
	tools.Span // of the text that names the block, in the text as it is now
	quote      string
	layout     BlockLayout
}

func (r recorder) resize(c *tools.Call, in resizeArgs) (tools.Fields, error) {
	d := r.drafts[r.page]
	if d == nil {
		return nil, problem("unsupported", "No page is open, and only one that is shows its blocks.")
	}
	if !in.BlockLayout.valid() {
		return nil, problem("invalid_arguments", "These sizes don't go together. Set one side, fullWidth, columns, or reset alone.")
	}
	if strings.TrimSpace(in.Expected) == "" {
		return nil, problem("text_mismatch", "Quote text inside the block.")
	}
	at, err := c.Locate(d.Document, tools.Quote{Text: in.Expected, From: in.From})
	if err != nil {
		return nil, err
	}
	r.sizes = append(r.sizes, newSize{at, d.Text[at.From:at.To], in.BlockLayout})
	return tools.Fields{"path": d.Path}, nil
}

// follow keeps a new size on its block after edits of the text before, which led to
// the text now. It tells whether the block is still there.
func (s *newSize) follow(edits []tools.Edit, now string) bool {
	from, to := s.From, s.To
	above, inside := 0, 0
	within := true
	for _, e := range edits {
		grown := len(e.Text) - (e.To - e.From)
		switch {
		case e.To <= s.From:
			above += grown
		case e.From < s.To:
			inside += grown
			within = within && s.From <= e.From && e.To <= s.To
			from, to = min(from, e.From), max(to, e.To)
		}
	}
	from, to = from+above, to+above+inside
	part := now[from:to]
	if at := strings.Index(part, s.quote); at >= 0 && at == strings.LastIndex(part, s.quote) {
		s.Span = tools.Span{From: from + at, To: from + at + len(s.quote)}
		return true
	}
	s.Span, s.quote = tools.Span{From: from, To: to}, part
	return within && strings.TrimSpace(part) != ""
}

// resized are the new sizes as the browser counts, in the text with all edits.
func (c *changes) resized() []ProposedEdit {
	var out []ProposedEdit
	for _, s := range c.sizes {
		from := offset.UTF16(c.drafts[c.page].Text[:s.From])
		out = append(out, ProposedEdit{
			Layout: &s.layout, From: from, To: from + offset.UTF16(s.quote), Expected: s.quote, Replacement: s.quote,
		})
	}
	return out
}

const layoutProperties = `"fullWidth":{"type":"boolean","description":"As wide as the page."},
  "width":{"type":"integer","minimum":48,"maximum":8192},
  "height":{"type":"integer","minimum":32,"maximum":8192},
  "widthScale":{"type":"number","minimum":0.1,"maximum":10},
  "heightScale":{"type":"number","minimum":0.1,"maximum":10},
  "reset":{"type":"boolean"}`

func (l BlockLayout) valid() bool {
	if l.Width != 0 && (l.Width < 48 || l.Width > 8192) || l.Height != 0 && (l.Height < 32 || l.Height > 8192) || len(l.ColumnWidths) > 256 || (l.EqualColumns && len(l.ColumnWidths) > 0) {
		return false
	}
	if l.FullWidth && (l.Width != 0 || l.WidthScale != 0) || (l.Width != 0 && l.WidthScale != 0) || (l.Height != 0 && l.HeightScale != 0) {
		return false
	}
	for _, scale := range []float64{l.WidthScale, l.HeightScale} {
		if scale != 0 && (scale < 0.1 || scale > 10) {
			return false
		}
	}
	for _, n := range l.ColumnWidths {
		if n < 64 || n > 4096 {
			return false
		}
	}
	changed := l.FullWidth || l.Width != 0 || l.Height != 0 || l.WidthScale != 0 || l.HeightScale != 0 || l.EqualColumns || len(l.ColumnWidths) > 0
	return changed != l.Reset
}
