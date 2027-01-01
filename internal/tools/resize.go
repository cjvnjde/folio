package tools

import (
	"encoding/json/v2"
	"math"
	"path"
	"slices"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/vault"
)

const (
	defaultTextWidth = 720
	narrowestView    = 300
	maxBlockSize     = 8192
)

// A block size is no part of the Markdown, so that a note stays the same Markdown and
// nobody has to merge anything. Sizes are kept in folio_sizes (vault/sizes.go) and
// synced across devices.
var resizeBlock = DefineWith(Tool{
	Name:        "resize_block",
	Description: "Change how large a picture, table, diagram, view, embed, HTML preview or formula of a note is shown, on all devices. The Markdown stays the same. For the full page width use fullWidth alone. For a picture or diagram set only one side. A row of pictures takes only a height, a view only a width, a board both. Use pixels, or widthScale and heightScale, where 1.25 is 25% larger. Tables also take equalColumns or columnWidths. For the usual size use reset alone.",
	Activity:    "Changing a size…", Did: "Changed a size in", Needs: []Scope{Write}, Changes: true,
}, resizeSchema(), func(c *Call, in resizeArgs) (Fields, error) {
	if !in.BlockLayout.Valid() {
		return nil, problem("invalid_arguments", "These sizes don't go together. Set one side, fullWidth, columns, or reset alone.")
	}
	if strings.TrimSpace(in.Expected) == "" {
		return nil, problem("text_mismatch", "Quote text inside the block.")
	}
	return c.change("resize_block", in, Target{in.ID, NoteInPlace}, func(ch *Change) error {
		at, err := c.Locate(ch.Before, Quote{Text: in.Expected, From: in.From})
		if err != nil {
			return err
		}
		existing, err := c.Files.EntrySizes(ch.Before.ID)
		if err != nil {
			return err
		}
		kept, changed, err := ComputeSize(c.Files, ch.Before, at, in.BlockLayout, existing, ch.Seed)
		if err != nil {
			return err
		}
		res := &BlockResize{
			Span:   at,
			Quote:  ch.Before.Text[at.From:at.To],
			Layout: in.BlockLayout,
		}
		if changed {
			res.Kept = &kept
		}
		ch.Resize = res
		return nil
	})
})

type resizeArgs struct {
	refArgs
	Expected string `json:"expectedText"`
	From     *int   `json:"from"`
	vault.BlockLayout
}

func resizeSchema() *jsonschema.Schema {
	var s jsonschema.Schema
	if err := json.Unmarshal([]byte(`{"type":"object","additionalProperties":false,"required":["id","expectedText"],"properties":{
  "id":{"type":"string","description":"ID, exact path from the root of the vault, or copied Folio link"},
  "expectedText":{"type":"string","description":"Exact text inside the block, which is there once, or give from. For a picture its whole Markdown."},
  "from":{"type":"integer","description":"Take the first place at or after this offset, for text that is there more than once."},
  "equalColumns":{"type":"boolean"},
  "columnWidths":{"type":"array","maxItems":256,"items":{"type":"integer","minimum":64,"maximum":4096},"description":"Pixels"},
  `+LayoutProperties+`
}}`), &s); err != nil {
		panic(err)
	}
	return &s
}

// LayoutProperties are the JSON Schema properties shared by resize_block and draw_on_image.
const LayoutProperties = `"fullWidth":{"type":"boolean","description":"As wide as the page."},
  "width":{"type":"integer","minimum":48,"maximum":8192},
  "height":{"type":"integer","minimum":32,"maximum":8192},
  "widthScale":{"type":"number","minimum":0.1,"maximum":10},
  "heightScale":{"type":"number","minimum":0.1,"maximum":10},
  "reset":{"type":"boolean"}`

// ComputeSize resolves a block at span in doc, validates layout against the block kind,
// and computes the KeptSize to persist in folio_sizes. When layout.Reset is true and the
// block has no existing size, changed is false.
func ComputeSize(files Files, doc vault.Document, span Span, layout vault.BlockLayout, existing []vault.KeptSize, seed string) (kept vault.KeptSize, changed bool, err error) {
	if !layout.Valid() {
		return vault.KeptSize{}, false, problem("invalid_arguments", "These sizes don't go together. Set one side, fullWidth, columns, or reset alone.")
	}
	blk, ok := links.BlockAt(doc.Text, span.From, span.To)
	if !ok {
		return vault.KeptSize{}, false, problem("invalid_arguments", "No resizable block found at that text.")
	}
	if !layoutFits(blk, layout) {
		return vault.KeptSize{}, false, problem("invalid_arguments", "This block cannot take those size options.")
	}

	norm, _, _ := links.BrowserSpan(doc.Text, 0, 0)
	blocks := links.NewBlocks(norm)
	mark := blocks.At(blk.From, blk.To)
	utf16From := offset.UTF16(norm[:blk.From])
	utf16To := utf16From + offset.UTF16(norm[blk.From:blk.To])
	place := vault.BlockPlace{
		Kind:  blk.Kind,
		From:  utf16From,
		To:    utf16To,
		File:  mark.File,
		Start: mark.Start,
		Nth:   new(mark.Nth),
	}

	var matched *vault.KeptSize
	for i := len(existing) - 1; i >= 0; i-- {
		one := existing[i]
		if one.Place == nil || one.Size == nil || one.Place.Kind != place.Kind {
			continue
		}
		if matchesBlock(*one.Place, blk.From, utf16From, blocks) {
			matched = &existing[i]
			break
		}
	}

	if layout.Reset {
		if matched == nil {
			return vault.KeptSize{}, false, nil
		}
		return vault.KeptSize{Entry: doc.ID, ID: matched.ID}, true, nil
	}

	id := newID("size", seed)
	if matched != nil {
		id = matched.ID
	}
	var prev *vault.BlockSize
	if matched != nil {
		prev = matched.Size
	}

	measuredW, measuredH := expectedDimensions(files, doc.Path, blk, prev)
	size, err := computeBlockSize(blk, layout, prev, measuredW, measuredH)
	if err != nil {
		return vault.KeptSize{}, false, err
	}
	return vault.KeptSize{Entry: doc.ID, ID: id, Place: &place, Size: &size}, true, nil
}

// ApplyKept updates an in-memory slice of KeptSize with a newly computed change so
// subsequent ComputeSize calls in the same run see prior resizes.
func ApplyKept(list []vault.KeptSize, change vault.KeptSize) []vault.KeptSize {
	out := slices.DeleteFunc(slices.Clone(list), func(one vault.KeptSize) bool { return one.ID == change.ID })
	if change.Size != nil {
		out = append(out, change)
	}
	return out
}

func layoutFits(blk links.Block, layout vault.BlockLayout) bool {
	if layout.Reset {
		return true
	}
	if blk.Kind != "table" && (layout.EqualColumns || len(layout.ColumnWidths) > 0) {
		return false
	}
	switch blk.Kind {
	case "table":
		if len(layout.ColumnWidths) > 0 && len(layout.ColumnWidths) != blk.Columns {
			return false
		}
		return blk.Columns > 0
	case "gallery":
		return !layout.FullWidth && layout.Width == 0
	case "view":
		return blk.ViewLayout != "" && (blk.ViewLayout == "board" || (layout.Height == 0 && layout.HeightScale == 0))
	default:
		return true
	}
}

func matchesBlock(p vault.BlockPlace, blockFromBytes, blockFromUTF16 int, blocks *links.Blocks) bool {
	if p.Nth != nil {
		from, _, found := blocks.Find(links.Mark{File: p.File, Start: p.Start, Nth: *p.Nth})
		return found && from == blockFromBytes
	}
	return p.From == blockFromUTF16
}

func expectedDimensions(files Files, docPath string, blk links.Block, prev *vault.BlockSize) (w, h int) {
	if prev != nil && prev.Width > 0 {
		w = prev.Width
	}
	if prev != nil && prev.Height > 0 && !(blk.HasShape && prev.Width > 0) {
		h = prev.Height
	}
	var picW, picH int
	if blk.Kind == "embed" && blk.HasShape && files != nil {
		picW, picH = pictureDimensions(files, docPath, blk.Target)
	}
	if w == 0 {
		if picW > 0 {
			w = min(picW, defaultTextWidth)
		} else {
			w = defaultTextWidth
		}
	}
	if h == 0 {
		if picW > 0 && picH > 0 {
			h = max(32, int(math.Round(float64(w)*float64(picH)/float64(picW))))
		} else {
			h = links.GuessHeight(blk)
			if h == 0 {
				h = 240
			}
		}
	}
	return w, h
}

func pictureDimensions(files Files, docPath, target string) (int, int) {
	clean := strings.TrimSpace(target)
	if i := strings.IndexAny(clean, "#?"); i >= 0 {
		clean = clean[:i]
	}
	if clean == "" || strings.HasPrefix(strings.ToLower(clean), "http://") || strings.HasPrefix(strings.ToLower(clean), "https://") {
		return 0, 0
	}
	rel := path.Clean(path.Join(path.Dir(docPath), clean))
	base := path.Base(clean)
	entries, _ := files.Tree()
	var fallback *vault.Entry
	for i := range entries {
		e := &entries[i]
		if e.Deleted || e.Kind != vault.KindAsset || e.Width <= 0 || e.Height <= 0 {
			continue
		}
		if e.Path == clean || e.Path == rel {
			return e.Width, e.Height
		}
		if fallback == nil && strings.EqualFold(path.Base(e.Path), base) {
			fallback = e
		}
	}
	if fallback != nil {
		return fallback.Width, fallback.Height
	}
	return 0, 0
}

func computeBlockSize(blk links.Block, layout vault.BlockLayout, prev *vault.BlockSize, measuredW, measuredH int) (vault.BlockSize, error) {
	if blk.Kind == "gallery" {
		scale := layout.HeightScale
		if scale == 0 {
			scale = layout.WidthScale
		}
		priorH := 0
		if prev != nil {
			priorH = prev.Height
		}
		h, err := axisSize(layout.Height, scale, measuredH, priorH, 32)
		if err != nil {
			return vault.BlockSize{}, err
		}
		return vault.BlockSize{Width: 0, Height: h}, nil
	}

	priorW, priorH := 0, 0
	var priorCols []int
	priorFull := false
	if prev != nil {
		priorW, priorH, priorCols, priorFull = prev.Width, prev.Height, prev.Columns, prev.FullWidth
	}

	w, err := axisSize(layout.Width, layout.WidthScale, measuredW, priorW, 48)
	if err != nil {
		return vault.BlockSize{}, err
	}
	if layout.FullWidth {
		w = 0
	}
	h, err := axisSize(layout.Height, layout.HeightScale, measuredH, priorH, 32)
	if err != nil {
		return vault.BlockSize{}, err
	}

	var cols []int
	if len(layout.ColumnWidths) > 0 {
		cols = slices.Clone(layout.ColumnWidths)
	} else if len(priorCols) > 0 {
		cols = slices.Clone(priorCols)
	}
	if layout.EqualColumns {
		baseW := w
		if baseW == 0 {
			baseW = measuredW
		}
		colW := max(64, baseW/blk.Columns)
		cols = make([]int, blk.Columns)
		for i := range cols {
			cols[i] = colW
		}
	} else if w > 0 && len(layout.ColumnWidths) == 0 && len(cols) > 0 && (layout.Width != 0 || layout.WidthScale != 0) {
		total := 0
		for _, n := range cols {
			total += n
		}
		if total > 0 {
			for i, n := range cols {
				cols[i] = max(64, int(math.Round(float64(n)*float64(w)/float64(total))))
			}
		}
	}
	if len(cols) > 0 {
		if blk.Kind != "table" || len(cols) != blk.Columns {
			return vault.BlockSize{}, problem("invalid_arguments", "Use one width per table column, between 64 and 4096 pixels.")
		}
		for _, n := range cols {
			if n < 64 || n > 4096 {
				return vault.BlockSize{}, problem("invalid_arguments", "Use one width per table column, between 64 and 4096 pixels.")
			}
		}
	}

	fullWidth := layout.FullWidth || (layout.Width == 0 && layout.WidthScale == 0 && priorFull)
	size := vault.BlockSize{Width: w, Height: h, FullWidth: fullWidth, Columns: cols}

	if blk.Kind == "table" {
		return size, nil
	}
	if blk.Kind == "view" {
		if size.Width > 0 && size.Width < narrowestView {
			size.Width = narrowestView
		}
		return size, nil
	}
	if blk.HasShape {
		if layout.FullWidth || layout.Width != 0 || layout.WidthScale != 0 {
			size.Height = 0
		} else {
			size.Width = 0
			size.FullWidth = false
		}
		return size, nil
	}
	return size, nil
}

func axisSize(explicit int, scale float64, current, prior, minimum int) (int, error) {
	if explicit == 0 && scale == 0 {
		return prior, nil
	}
	val := explicit
	if val == 0 {
		val = int(math.Round(float64(current) * scale))
	}
	if val < minimum || val > maxBlockSize {
		return 0, problem("invalid_arguments", "Choose a smaller size or open the block first.")
	}
	return val, nil
}
