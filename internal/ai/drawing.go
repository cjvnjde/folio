package ai

import (
	"fmt"
	"regexp"
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/tools"
)

// The browser draws the marks, so the owner can move, restyle or delete each one.
// That is why it only works while the note is open.
var drawOnImage = tools.DefineWith(tools.Tool{
	Name:        "draw_on_image",
	Description: "Draw simple marks on top of this picture, or replace marks drawn earlier. The picture underneath stays unchanged and every mark stays editable. Can't be combined with edit_image.",
	Activity:    "Drawing…", Did: "Drew on", Needs: []tools.Scope{tools.Write}, Changes: true,
}, drawingSchema, func(c *tools.Call, in Drawing) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok || r.about == nil {
		return nil, problem("unsupported", "There is no picture to draw on here.")
	}
	return r.drawOn(in)
})

var drawingSchema = tools.SchemaOf(`{"type":"object","required":["marks"],"additionalProperties":false,"properties":{
 "marks":{"type":"array","maxItems":64,"description":"New marks in drawing order. Empty when only removing.","items":{"type":"object","required":["kind","points"],"additionalProperties":false,"properties":{
  "kind":{"type":"string","enum":["line","arrow","rect","ellipse","pen","highlighter","text"]},
  "points":{"type":"array","minItems":1,"maxItems":256,"description":"line: both ends. arrow: tail, then tip, at least 80 units apart. rect and ellipse: two opposite corners of the bounding box. pen and highlighter: at least two points of a freehand stroke. text: only the top left corner.","items":{"type":"object","required":["x","y"],"additionalProperties":false,"properties":{"x":{"type":"number","description":"0 is the left edge and 1000 the right edge."},"y":{"type":"number","description":"0 is the top edge and 1000 the bottom edge."}}}},
  "color":{"type":"string","description":"red, orange, yellow, green, blue, purple, black, white, or any other color as a code such as #1d7874. Default red."},
  "size":{"type":"string","enum":["thin","medium","thick"],"description":"Line width or text size. Default medium."},
  "text":{"type":"string","description":"The label of kind text, or an optional label for an arrow. An arrow label is placed behind its tail automatically, so leave room for it there and do not add a separate text mark. At most 1024 UTF-8 bytes."}}}},
 "remove":{"type":"array","maxItems":200,"description":"IDs of earlier marks to delete or replace.","items":{"type":"integer","minimum":1}}}}`)

// The browser draws on the picture that the owner commented on. A copy from the image
// model is another one, which nobody has seen yet.
var errMixed = problem("mixed_changes", "Marks on the picture can't go into one answer with another change of this page, or with one by the image model. Finish with one, and offer the other.")

func (r recorder) drawOn(marks Drawing) (tools.Fields, error) {
	d := r.drafts[r.page]
	if len(d.edits) > 0 {
		return nil, errMixed
	}
	if r.drawing != nil {
		before := r.drawing.Draw
		marks = Drawing{Marks: slices.Concat(before.Marks, marks.Marks), Remove: slices.Concat(before.Remove, marks.Remove)}
	}
	if !marks.fits(r.about.marks) {
		return nil, problem("invalid_arguments", "These marks can't be drawn. Check the color and the points of each kind, and the IDs in remove.")
	}
	at := r.spans[0]
	quote := d.Text[at.From:at.To]
	from := offset.UTF16(d.Text[:at.From])
	r.drawing = &ProposedEdit{Draw: &marks, From: from, To: from + offset.UTF16(quote), Expected: quote, Replacement: quote}
	return tools.Fields{"path": r.about.Path}, nil
}

var (
	markKinds  = []MarkKind{MarkKindLine, MarkKindArrow, MarkKindRect, MarkKindEllipse, MarkKindPen, MarkKindHighlighter, MarkKindText}
	markColors = []MarkColor{MarkColorRed, MarkColorOrange, MarkColorYellow, MarkColorGreen, MarkColorBlue, MarkColorPurple, MarkColorBlack, MarkColorWhite}
	markSizes  = []MarkSize{MarkSizeThin, MarkSizeMedium, MarkSizeThick}
	colorCode  = regexp.MustCompile(`^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`)
)

func (c MarkColor) valid() bool {
	return c == "" || slices.Contains(markColors, c) || colorCode.MatchString(string(c))
}

// Labels scale with the longer side of the picture, like in the editor. Give
// their size on the grid of the points, so the model can place marks around them.
func labelSize(width, height int) string {
	const char, line = 0.015, 0.036 // of the longer side, at medium size
	longer := float64(max(width, height, 1))
	return fmt.Sprintf("A medium text label takes about %.0f units of x per character and %.0f units of y per line. Thin is half and thick is double that.",
		1000*char*longer/float64(max(width, 1)), 1000*line*longer/float64(max(height, 1)))
}

func validMarks(marks []PlacedMark) bool {
	if len(marks) > 2000 {
		return false
	}
	for i, m := range marks {
		if m.ID != i+1 || !slices.Contains(markKinds, m.Kind) || !m.Color.valid() || len(m.Text) > 1024 {
			return false
		}
	}
	return true
}

// fits tells whether the marks can be drawn on a picture with so many earlier ones.
func (d Drawing) fits(existing int) bool {
	if len(d.Marks) > 64 || len(d.Marks)+len(d.Remove) == 0 {
		return false
	}
	for i, id := range d.Remove {
		if id < 1 || id > existing || slices.Contains(d.Remove[:i], id) {
			return false
		}
	}
	for _, m := range d.Marks {
		if !slices.Contains(markKinds, m.Kind) || !m.Color.valid() || m.Size != "" && !slices.Contains(markSizes, m.Size) {
			return false
		}
		count := len(m.Points)
		switch m.Kind {
		case MarkKindText:
			if count != 1 || strings.TrimSpace(m.Text) == "" {
				return false
			}
		case MarkKindPen, MarkKindHighlighter:
			if count < 2 || count > 256 {
				return false
			}
		default:
			if count != 2 || m.Points[0] == m.Points[1] {
				return false
			}
		}
		if len(m.Text) > 1024 || strings.ContainsRune(m.Text, 0) || m.Text != "" && m.Kind != MarkKindText && m.Kind != MarkKindArrow {
			return false
		}
		// Models can slightly overshoot an edge.
		for i, p := range m.Points {
			m.Points[i] = Point{min(max(p.X, 0), 1000), min(max(p.Y, 0), 1000)}
		}
	}
	return true
}
