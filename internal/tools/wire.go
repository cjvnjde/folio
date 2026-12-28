package tools

import "folio/internal/vault"

// This file has what the canvas tools exchange with the browser, which is the
// only one that can draw. The browser's copy in web/src/api/wire is generated
// from it: run ./scripts/check.sh --fix after a change, and update contributing/api.md.
//
// Shape is also what a model sends. Its JSON Schema is in canvas.go.

// ShapeKind is one of the tools of a canvas.
type ShapeKind string

const (
	ShapeKindRect    ShapeKind = "rect"
	ShapeKindEllipse ShapeKind = "ellipse"
	ShapeKindDiamond ShapeKind = "diamond"
	ShapeKindText    ShapeKind = "text"
	ShapeKindArrow   ShapeKind = "arrow"
	ShapeKindLine    ShapeKind = "line"
	ShapeKindPen     ShapeKind = "pen"
	ShapeKindImage   ShapeKind = "image"
	// ShapeKindOther is something that Folio has no tool for, such as a frame.
	ShapeKindOther ShapeKind = "other"
)

// ShapeColor is one of the colors of a canvas.
type ShapeColor string

const (
	ShapeColorDefault ShapeColor = "default"
	ShapeColorRed     ShapeColor = "red"
	ShapeColorOrange  ShapeColor = "orange"
	ShapeColorGreen   ShapeColor = "green"
	ShapeColorBlue    ShapeColor = "blue"
	ShapeColorPurple  ShapeColor = "purple"
)

// ShapeStroke is a line width of a canvas.
type ShapeStroke string

const (
	ShapeStrokeThin   ShapeStroke = "thin"
	ShapeStrokeMedium ShapeStroke = "medium"
	ShapeStrokeBold   ShapeStroke = "bold"
)

// ShapeHeads are the ends of an arrow that have a head.
type ShapeHeads string

const (
	ShapeHeadsEnd   ShapeHeads = "end"
	ShapeHeadsStart ShapeHeads = "start"
	ShapeHeadsBoth  ShapeHeads = "both"
	ShapeHeadsNone  ShapeHeads = "none"
)

// ShapeLayer moves a shape in front of all others or behind them.
type ShapeLayer string

const (
	ShapeLayerFront ShapeLayer = "front"
	ShapeLayerBack  ShapeLayer = "back"
)

// Shape is something on a canvas. All places are in pixels of the canvas, from
// the top left and before a rotation. What is left out is as usual for a new
// shape, and stays as it is for a change.
type Shape struct {
	ID     string    `json:"id"`
	Kind   ShapeKind `json:"kind,omitempty"`
	X      *float64  `json:"x,omitempty"`
	Y      *float64  `json:"y,omitempty"`
	Width  *float64  `json:"width,omitempty"`
	Height *float64  `json:"height,omitempty"`
	// Angle is in degrees, clockwise.
	Angle *float64 `json:"angle,omitempty"`
	// Text is that of a text, inside a box, or beside an arrow.
	Text     *string    `json:"text,omitempty"`
	TextSize *float64   `json:"textSize,omitempty"`
	Color    ShapeColor `json:"color,omitempty"`
	// TextColor is that of a label, if it differs from the lines around it.
	TextColor ShapeColor  `json:"textColor,omitempty"`
	Filled    *bool       `json:"filled,omitempty"`
	Stroke    ShapeStroke `json:"stroke,omitempty"`
	Dashed    *bool       `json:"dashed,omitempty"`
	// Sketch makes the lines look drawn by hand.
	Sketch *bool `json:"sketch,omitempty"`
	// From and To are the IDs of the shapes that an arrow connects. An empty
	// one ends a connection.
	From *string `json:"from,omitempty"`
	To   *string `json:"to,omitempty"`
	// Points are the way of a line, an arrow or a pen, each as x and y.
	Points [][]float64 `json:"points,omitempty"`
	// Curved draws a smooth line through the points.
	Curved *bool      `json:"curved,omitempty"`
	Heads  ShapeHeads `json:"heads,omitempty"`
	// Group is the name of a group that moves together. Empty leaves it.
	Group *string    `json:"group,omitempty"`
	Layer ShapeLayer `json:"layer,omitempty"`
	// Image is the path of a picture in the vault.
	Image string `json:"image,omitempty"`
}

// CanvasEdit is one step of changes to a canvas, in the order remove, add,
// change.
type CanvasEdit struct {
	// ID makes the IDs of new shapes unique.
	ID     string   `json:"id"`
	Remove []string `json:"remove,omitempty"`
	Add    []Shape  `json:"add,omitempty"`
	Change []Shape  `json:"change,omitempty"`
}

// CanvasCall asks for a canvas as it looks after some changes, which the
// browser doesn't save. A run of the assistant asks the browser that started it,
// and gets the answer at PUT /api/ai/runs/{id}/canvas/{call}. An MCP client asks
// all that are open, and gets the first answer at PUT /api/canvas/{call}.
type CanvasCall struct {
	ID string `json:"id"`
	// Entry is the file, or absent for a new canvas.
	Entry *vault.Entry `json:"entry,omitempty"`
	// Revision is the version of the file to start from, which can be in the trash.
	// Without it, that is the newest one.
	Revision int64        `json:"revision,omitzero"`
	Edits    []CanvasEdit `json:"edits,omitempty"`
	// All asks for every shape, and not only for the places of those that the
	// last edit changed.
	All bool `json:"all,omitzero"`
	// Saved asks for the file on the server, without what a browser has not sent
	// yet, and to get the changed one back.
	Saved bool `json:"saved,omitzero"`
	// File asks to get the changed canvas back, to save it when no browser does.
	File bool `json:"file,omitzero"`
}

// CanvasResult is what the browser found.
type CanvasResult struct {
	// Error tells the model what is wrong with the last change.
	Error  string  `json:"error,omitempty"`
	Shapes []Shape `json:"shapes,omitempty"`
	// Problems are things that look wrong, such as boxes that overlap.
	Problems []string `json:"problems,omitempty"`
	// Picture is a PNG in Base64.
	Picture []byte `json:"picture,omitempty" tstype:"string"`
	// File is the content of the changed canvas, if the call asked for it.
	File string `json:"file,omitempty"`
}
