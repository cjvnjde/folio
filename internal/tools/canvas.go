package tools

import (
	"cmp"
	"encoding/json/v2"
	"net/http"
	"path"
	"slices"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/vault"
)

// A canvas is a drawing in a file of its own, which notes show. Only the browser
// can read and draw one, so the tools ask it to.

// CanvasExt is the extension of its file.
const CanvasExt = ".excalidraw"

// IsCanvas tells whether a path is that of a canvas.
func IsCanvas(name string) bool { return strings.EqualFold(path.Ext(name), CanvasExt) }

func (c *Call) canvas(ref string) (vault.Entry, error) {
	e, err := c.file(ref)
	if err != nil {
		return e, err
	}
	if !IsCanvas(e.Path) {
		return e, problem("not_found", "This is not a canvas. The file of one ends in "+CanvasExt+".")
	}
	return e, nil
}

type readCanvasArgs struct {
	refArgs
	Offset int `json:"offset,omitempty" jsonschema:"nextOffset of the page before"`
}

var readCanvas = Define(Tool{
	Name:        "read_canvas",
	Description: "Look at a canvas. Returns its shapes from back to front with their places, and a picture. Always do this before you answer a question about a canvas or change it.",
	Activity:    "Looking at a canvas…", Did: "Looked at", Needs: []Scope{Read},
}, func(c *Call, in readCanvasArgs) (Fields, error) {
	e, err := c.canvas(in.ID)
	if err != nil {
		return nil, err
	}
	seen, err := c.Changes.Look(CanvasCall{Entry: &e, All: true})
	if err != nil {
		return nil, err
	}
	if in.Offset < 0 || in.Offset > 0 && in.Offset >= len(seen.Shapes) {
		return nil, problem("invalid_offset", "There are no more shapes. Pass nextOffset unchanged.")
	}
	out := Fields{"path": e.Path}
	shapes, size := []Shape{}, 0
	for _, shape := range seen.Shapes[in.Offset:] {
		data, err := json.Marshal(shape)
		if err != nil {
			return nil, err
		}
		if size += len(data); c.Limits.Text > 0 && size > 2*c.Limits.Text && len(shapes) > 0 {
			out["nextOffset"] = in.Offset + len(shapes)
			break
		}
		shapes = append(shapes, shape)
	}
	out["shapes"] = shapes
	c.showCanvas(e.Path, seen)
	return out, nil
})

func (c *Call) showCanvas(name string, seen CanvasResult) {
	if len(seen.Picture) > 0 && http.DetectContentType(seen.Picture) == "image/png" {
		c.Media = append(c.Media, Media{name, "image/png", seen.Picture})
	}
}

const shapeProperties = `
    "x":{"type":"number","description":"Left edge in pixels. The canvas has no limits, and negative values are fine."},
    "y":{"type":"number","description":"Top edge in pixels, growing downwards."},
    "width":{"type":"number","description":"Left out for a new rect, ellipse or diamond, its size suits its text. For a text, the width at which it wraps; a shorter one is only as wide as it is. A picture keeps its proportions inside of width and height."},
    "height":{"type":"number"},
    "angle":{"type":"number","description":"Rotation in degrees, clockwise."},
    "text":{"type":"string","description":"Content of a text, or the label in a box or beside an arrow. Plain text, not Markdown. Empty removes a label."},
    "textSize":{"type":"number","minimum":8,"maximum":200,"description":"Pixels. Default 20. Use 28 to 36 for titles."},
    "color":{"type":"string","enum":["default","red","orange","green","blue","purple"],"description":"Lines and text. default is black, or white in dark mode."},
    "textColor":{"type":"string","enum":["default","red","orange","green","blue","purple"],"description":"Color of a label, if it differs from color."},
    "filled":{"type":"boolean","description":"Fill the inside with a light tone of the color."},
    "stroke":{"type":"string","enum":["thin","medium","bold"]},
    "dashed":{"type":"boolean"},
    "sketch":{"type":"boolean","description":"Lines and text look drawn by hand."},
    "from":{"type":"string","description":"For an arrow, the ID of the shape where it starts. It then stays connected, and its ends are placed by themselves. In a change, empty disconnects."},
    "to":{"type":"string","description":"For an arrow, the ID of the shape where it ends."},
    "points":{"type":"array","maxItems":512,"items":{"type":"array","minItems":2,"maxItems":2,"items":{"type":"number"}},"description":"Absolute [x,y] points of a line, an arrow or a pen stroke. Between connected shapes only for a way around something: the corners between them."},
    "curved":{"type":"boolean","description":"Draw a smooth curve through the points instead of straight parts."},
    "heads":{"type":"string","enum":["end","start","both","none"],"description":"Arrowheads. Default end."},
    "group":{"type":"string","description":"Shapes with the same group name are selected and moved together. In a change, empty leaves the group."},
    "layer":{"type":"string","enum":["front","back"],"description":"Move in front of or behind everything else. New shapes are in front."}`

var editCanvasSchema = SchemaOf(`{
  "type":"object","additionalProperties":false,
  "properties":{
    "id":{"type":"string","description":"A canvas that exists: its ID or path."},
    "name":{"type":"string","description":"Only for a new canvas: a short title that becomes its file name, such as Trip plan."},
    "note":{"type":"string","description":"Only for a new canvas: ID or path of the note that will show it. By default the page that the owner has open."},
    "remove":{"type":"array","maxItems":512,"items":{"type":"string"},"description":"IDs of shapes."},
    "add":{"type":"array","maxItems":256,"items":{"type":"object","required":["id","kind"],"additionalProperties":false,"properties":{
    "id":{"type":"string","description":"A new short ID of letters, digits, - and _, for arrows and later changes."},
    "kind":{"type":"string","enum":["rect","ellipse","diamond","text","arrow","line","pen","image"]},
    "image":{"type":"string","description":"For kind image: the path of a picture in the vault."},` + shapeProperties + `}}},
    "change":{"type":"array","maxItems":256,"description":"Only what is different.","items":{"type":"object","required":["id"],"additionalProperties":false,"properties":{
    "id":{"type":"string"},
    "kind":{"type":"string","enum":["rect","ellipse","diamond"],"description":"Turn one of these into another."},` + shapeProperties + `}}}
  }
}`)

// SchemaOf reads the schema of a tool that needs more than the tags of a struct.
func SchemaOf(raw string) *jsonschema.Schema {
	var s jsonschema.Schema
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		panic(err)
	}
	return &s
}

type editCanvasArgs struct {
	ID     string   `json:"id,omitempty"`
	Name   string   `json:"name,omitempty"`
	Note   string   `json:"note,omitempty"`
	Remove []string `json:"remove,omitempty"`
	Add    []Shape  `json:"add,omitempty"`
	Change []Shape  `json:"change,omitempty"`
}

var editCanvas = DefineWith(Tool{
	Name:        "edit_canvas",
	Description: "Draw on a canvas or change what is on it. Read the topic canvas of guide before your first call. Give the id of one that exists, or the name of a new one. Runs remove, then add, then change, and after an error nothing of the call was done. Returns the places of the new and changed shapes, what looks wrong, and a picture: look at it and correct mistakes with another call. A new canvas needs the returned embed on a line of its own in a note, or nobody finds it.",
	Activity:    "Drawing…", Did: "Drew on", Needs: []Scope{Write, Read}, Changes: true,
}, editCanvasSchema, func(c *Call, in editCanvasArgs) (Fields, error) {
	if (in.ID == "") == (in.Name == "") {
		return nil, problem("invalid_arguments", "Give either the id of a canvas, or the name of a new one.")
	}
	if len(in.Remove)+len(in.Add)+len(in.Change) == 0 {
		return nil, problem("invalid_arguments", "Nothing to change.")
	}
	if len(in.Remove) > 512 || len(in.Add) > 256 || len(in.Change) > 256 {
		return nil, problem("invalid_arguments", "Too many shapes in one call. Split it.")
	}
	args := in
	edit := CanvasEdit{Remove: in.Remove, Add: slices.Clone(in.Add), Change: in.Change}
	for _, shape := range slices.Concat(in.Add, in.Change) {
		if err := checkShape(shape); err != nil {
			return nil, err
		}
	}
	for i := range edit.Add {
		if edit.Add[i].Image == "" {
			continue
		}
		picture, err := c.file(edit.Add[i].Image)
		if err != nil || !IsPictureFile(picture.Path) {
			return nil, problem("not_found", "Picture not found: "+edit.Add[i].Image+". Find its path with search.")
		}
		edit.Add[i].Image = picture.Path
	}
	target, name, note := Target{in.ID, InPlace}, "", vault.Document{}
	if in.Name != "" {
		var err error
		if name, note, err = c.newAsset(in.Name, CanvasExt, in.Note); err != nil {
			return nil, err
		}
		target = newFile
	}
	ch, done, err := c.Changes.Begin("edit_canvas", args, target)
	if err != nil || done != nil {
		return done, err
	}
	ch.Kind, ch.Path = vault.OpKindAsset, name
	if name == "" {
		if ch.Before.Kind != vault.KindAsset || !IsCanvas(ch.Before.Path) {
			return nil, problem("not_found", "This is not a canvas. The file of one ends in "+CanvasExt+".")
		}
		ch.Path = ch.Before.Path
	} else {
		// Only now, as a repeated call finds the canvas that it made.
		if err := cmp.Or(c.unused(name, "canvas"), Free(c.Files, name, vault.KindAsset, "")); err != nil {
			return nil, err
		}
		ch.EntityID = newID("asset", ch.OpID)
	}
	edit.ID = newID("shapes", ch.OpID)[:8]
	seen, out, err := c.Changes.Draw(ch, edit)
	if err != nil {
		return nil, err
	}
	out["path"], out["shapes"] = ch.Path, seen.Shapes
	if len(seen.Problems) > 0 {
		out["problems"] = seen.Problems
	}
	if name != "" {
		out["embed"] = "!" + strings.Replace(links.Markdown(note.Path, name), CanvasExt+"](", "](", 1)
	}
	c.showCanvas(ch.Path, seen)
	return out, nil
})

// newAsset returns the path of a new canvas or sheet: where the app keeps the
// attachments of a note.
func (c *Call) newAsset(name, ext, ref string) (string, vault.Document, error) {
	name = strings.TrimSpace(strings.TrimSuffix(name, ext)) + ext
	if name == ext || len(name) > 120+len(ext) || strings.Contains(name, "/") || !vault.ValidPath(name) {
		return "", vault.Document{}, problem("invalid_arguments", "Use a short title without special characters as the name.")
	}
	if ref = cmp.Or(ref, c.Note); ref == "" {
		return "", vault.Document{}, problem("invalid_arguments", "Give the note that will show it.")
	}
	note, err := c.note(ref)
	if err != nil {
		return "", note, err
	}
	full := path.Join(c.Attachments, name)
	// The folder for all attachments can be one that a limited caller may not write to.
	if c.Attachments == "" || !Inside(c.Folder, full) {
		full = path.Join(path.Dir(note.Path), "assets", name)
	}
	full, err = c.destination(full)
	return full, note, err
}

// unused makes sure that a new canvas or sheet replaces nothing.
func (c *Call) unused(name, kind string) error {
	tree, _ := c.Files.Tree()
	for _, e := range tree {
		if !e.Deleted && links.Fold(e.Path) == links.Fold(name) {
			return problem("exists", "There is already a "+kind+" "+e.Path+". Change it by its id, or choose another name.")
		}
	}
	return nil
}

// IsPictureFile tells by its name whether notes and canvases show a file as a picture.
func IsPictureFile(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg":
		return true
	}
	return false
}

var (
	shapeKinds   = []ShapeKind{ShapeKindRect, ShapeKindEllipse, ShapeKindDiamond, ShapeKindText, ShapeKindArrow, ShapeKindLine, ShapeKindPen, ShapeKindImage}
	shapeColors  = []ShapeColor{ShapeColorDefault, ShapeColorRed, ShapeColorOrange, ShapeColorGreen, ShapeColorBlue, ShapeColorPurple}
	shapeStrokes = []ShapeStroke{ShapeStrokeThin, ShapeStrokeMedium, ShapeStrokeBold}
	shapeHeads   = []ShapeHeads{ShapeHeadsEnd, ShapeHeadsStart, ShapeHeadsBoth, ShapeHeadsNone}
	shapeLayers  = []ShapeLayer{ShapeLayerFront, ShapeLayerBack}
)

// checkShape finds values that no canvas can have. What depends on the other
// shapes, the browser checks.
func checkShape(s Shape) error {
	wrong := func(what string) error {
		return problem("invalid_shape", "Shape "+cmp.Or(offset.Left(s.ID, 64), "without an ID")+": "+what)
	}
	switch {
	case s.ID == "":
		return wrong("an ID is missing.")
	case !oneOf(shapeKinds, s.Kind) || !oneOf(shapeColors, s.Color) || !oneOf(shapeColors, s.TextColor) || !oneOf(shapeStrokes, s.Stroke) || !oneOf(shapeHeads, s.Heads) || !oneOf(shapeLayers, s.Layer):
		return wrong("use only the listed values for kind, color, stroke, heads and layer.")
	case s.Text != nil && (len(*s.Text) > 8192 || strings.ContainsRune(*s.Text, 0)):
		return wrong("the text is too long.")
	case len(s.Points) > 512:
		return wrong("use up to 512 points.")
	case s.TextSize != nil && (*s.TextSize < 8 || *s.TextSize > 200):
		return wrong("textSize is from 8 to 200.")
	}
	const limit = 1e6
	numbers := slices.Concat(s.Points...)
	for _, p := range s.Points {
		if len(p) != 2 {
			return wrong("each point is [x,y].")
		}
	}
	for _, size := range []*float64{s.Width, s.Height} {
		if size != nil && *size < 0 {
			return wrong("width and height can't be negative.")
		}
	}
	for _, n := range []*float64{s.X, s.Y, s.Width, s.Height, s.Angle} {
		if n != nil {
			numbers = append(numbers, *n)
		}
	}
	for _, n := range numbers {
		if n < -limit || n > limit {
			return wrong("a number is too large.")
		}
	}
	return nil
}

// oneOf also accepts what is left out.
func oneOf[T ~string](values []T, value T) bool { return value == "" || slices.Contains(values, value) }
