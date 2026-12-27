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
	Description: "Change how large a picture, table, diagram, board, embed, HTML preview or formula of the open page is shown. The Markdown stays the same. For the full page width use fullWidth alone. For a picture or diagram set one side, and the other follows. A board and a row of pictures take only a height. Use pixels, or widthScale and heightScale, where 1.25 is 25% larger than now. Tables also take equalColumns or columnWidths. For the usual size use reset alone. Can't be combined with changes to the text.",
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

var errMixed = problem("mixed_changes", "The text of a page, the sizes on it and the marks on a picture can't change in one answer. Finish with one, and offer the other.")

func (r recorder) resize(c *tools.Call, in resizeArgs) (tools.Fields, error) {
	d := r.drafts[r.page]
	if len(d.edits) > 0 || r.drawing != nil {
		return nil, errMixed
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
	from, block := offset.UTF16(d.Text[:at.From]), d.Text[at.From:at.To]
	r.sizes = append(r.sizes, ProposedEdit{
		Layout: &in.BlockLayout, From: from, To: from + offset.UTF16(block), Expected: block, Replacement: block,
	})
	return tools.Fields{"path": d.Path}, nil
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
