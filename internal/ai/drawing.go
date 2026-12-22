package ai

import (
	"encoding/json/v2"
	"fmt"
	"slices"
	"strings"
)

// Marks use the kinds, colors and widths of the drawing tools in the editor.
// The browser draws them, so the owner can move, restyle or delete each one.
const drawTool = `{"type":"function","function":{"name":"draw_on_image","description":"Draw simple marks on top of this picture, or replace marks drawn earlier. The picture underneath stays unchanged and every mark stays editable.","parameters":{"type":"object","required":["marks"],"additionalProperties":false,"properties":{
 "marks":{"type":"array","maxItems":64,"description":"New marks in drawing order. Empty when only removing.","items":{"type":"object","required":["kind","points"],"additionalProperties":false,"properties":{
  "kind":{"type":"string","enum":["line","arrow","rect","ellipse","pen","highlighter","text"]},
  "points":{"type":"array","minItems":1,"maxItems":256,"description":"line: both ends. arrow: tail, then tip, at least 80 units apart. rect and ellipse: two opposite corners of the bounding box. pen and highlighter: at least two points of a freehand stroke. text: only the top left corner.","items":{"type":"object","required":["x","y"],"additionalProperties":false,"properties":{"x":{"type":"number","description":"0 is the left edge and 1000 the right edge."},"y":{"type":"number","description":"0 is the top edge and 1000 the bottom edge."}}}},
  "color":{"type":"string","enum":["red","orange","yellow","green","blue","purple","black","white"]},
  "size":{"type":"string","enum":["thin","medium","thick"],"description":"Line width or text size. Default medium."},
  "text":{"type":"string","description":"The label of kind text, or an optional label for an arrow. An arrow label is placed behind its tail automatically, so leave room for it there and do not add a separate text mark."}}}},
 "remove":{"type":"array","maxItems":200,"description":"IDs of earlier marks to delete or replace.","items":{"type":"integer","minimum":1}}}}}}`

const drawPolicy = ` For simple marks on top of the picture (lines, arrows, boxes, circles, underlines, highlights, crossing out, freehand strokes, short labels) call draw_on_image once with every mark. Place them precisely on what the user refers to, without covering it. Pick a color that stands out unless the user names one. To move, restyle or delete an earlier mark, put its ID in remove and add its replacement to marks. Match each ID by kind, color and position. Every earlier mark that the latest comment does not mention stays: never list it in remove. Leave a gap between labels, arrows and other marks, using the given label size. Prefer draw_on_image over edit_image whenever such marks do what the user asks.`

type point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

type mark struct {
	Kind   string  `json:"kind"`
	Color  string  `json:"color,omitzero"`
	Size   string  `json:"size,omitzero"`
	Points []point `json:"points"`
	Text   string  `json:"text,omitzero"`
}

type drawing struct {
	Marks  []mark `json:"marks"`
	Remove []int  `json:"remove,omitempty"`
}

// A mark that is already on the picture, by its bounding box.
type placedMark struct {
	ID    int    `json:"id"`
	Kind  string `json:"kind"`
	Color string `json:"color"`
	From  point  `json:"from"`
	To    point  `json:"to"`
	Text  string `json:"text,omitzero"`
}

var (
	markKinds  = []string{"line", "arrow", "rect", "ellipse", "pen", "highlighter", "text"}
	markColors = []string{"", "red", "orange", "yellow", "green", "blue", "purple", "black", "white"}
	markSizes  = []string{"", "thin", "medium", "thick"}
)

// Labels scale with the longer side of the picture, like in the editor. Give
// their size on the grid of the points, so the model can place marks around them.
func labelSize(width, height int) string {
	const char, line = 0.015, 0.036 // of the longer side, at medium size
	longer := float64(max(width, height, 1))
	return fmt.Sprintf("A medium text label takes about %.0f units of x per character and %.0f units of y per line. Thin is half and thick is double that.",
		1000*char*longer/float64(max(width, 1)), 1000*line*longer/float64(max(height, 1)))
}

func validMarks(marks []placedMark) bool {
	if len(marks) > 2000 {
		return false
	}
	for i, m := range marks {
		if m.ID != i+1 || !slices.Contains(markKinds, m.Kind) || !slices.Contains(markColors, m.Color) || len(m.Text) > 1024 {
			return false
		}
	}
	return true
}

func parseDrawing(arguments string, existing int) (drawing, bool) {
	var d drawing
	if json.Unmarshal([]byte(arguments), &d, json.RejectUnknownMembers(true)) != nil || len(d.Marks) > 64 || len(d.Marks)+len(d.Remove) == 0 {
		return d, false
	}
	for i, id := range d.Remove {
		if id < 1 || id > existing || slices.Contains(d.Remove[:i], id) {
			return d, false
		}
	}
	for _, m := range d.Marks {
		if !slices.Contains(markKinds, m.Kind) || !slices.Contains(markColors, m.Color) || !slices.Contains(markSizes, m.Size) {
			return d, false
		}
		count := len(m.Points)
		switch m.Kind {
		case "text":
			if count != 1 || strings.TrimSpace(m.Text) == "" {
				return d, false
			}
		case "pen", "highlighter":
			if count < 2 || count > 256 {
				return d, false
			}
		default:
			if count != 2 || m.Points[0] == m.Points[1] {
				return d, false
			}
		}
		if len(m.Text) > 1024 || strings.ContainsRune(m.Text, 0) || m.Text != "" && m.Kind != "text" && m.Kind != "arrow" {
			return d, false
		}
		// Models can slightly overshoot an edge.
		for i, p := range m.Points {
			m.Points[i] = point{min(max(p.X, 0), 1000), min(max(p.Y, 0), 1000)}
		}
	}
	return d, true
}
