package ai

import "folio/internal/vault"

// This file has the JSON bodies of the assistant's routes (routes.go). The
// browser's copy in web/src/api/wire is generated from it: run
// ./scripts/check.sh --fix after a change, and update docs/api.md.
//
// Some of these types are also what the model sends in a tool call. Its
// JSON Schema is beside the code that handles the call.

// Config is how the assistant is set up: whether a provider is configured
// and which of its models the owner turned on.
type Config struct {
	Configured bool `json:"configured"`
	// Endpoint is the provider's origin, to show where prompts go.
	Endpoint      string `json:"endpoint"`
	ModelSettings `tstype:",extends"`
}

// ModelSettings are the owner's choices in Settings → AI, and the body of
// PUT /api/ai/models.
type ModelSettings struct {
	// Model is the default chat model.
	Model         string `json:"model"`
	DefaultEffort string `json:"defaultEffort,omitempty"`
	// Models maps each enabled chat model to its enabled thinking levels.
	Models      map[string][]string `json:"models"`
	ImageModel  string              `json:"imageModel"`
	ImageModels []string            `json:"imageModels"`
}

// AvailableModel is a model the provider offers.
type AvailableModel struct {
	ID    string `json:"id"`
	Chat  bool   `json:"chat"`
	Image bool   `json:"image"`
	// Levels are its thinking levels. Absent when the provider does not say,
	// empty when the model cannot reason.
	Levels []string `json:"levels,omitzero"`
}

// ModelCatalog is the answer of GET /api/ai/models.
type ModelCatalog struct {
	Config Config           `json:"config"`
	Models []AvailableModel `json:"models"`
}

// RunRequest is the body of POST /api/ai/runs: one prompt about one note,
// with the text the user sees.
type RunRequest struct {
	// ID is chosen by the browser, so a repeated POST starts nothing new.
	ID           string `json:"requestId"`
	DocumentID   string `json:"documentId"`
	BaseRevision int64  `json:"baseRevision"`
	// Hash is the SHA-256 of Text in hex.
	Hash            string `json:"hash"`
	Text            string `json:"text"`
	Model           string `json:"model,omitempty"`
	ReasoningEffort string `json:"reasoningEffort,omitempty"`
	Prompt          string `json:"prompt"`
	Theme           Theme  `json:"theme,omitempty"`
	// Now is the browser's time with its zone, in RFC 3339.
	Now       string     `json:"now,omitempty"`
	Passages  []Passage  `json:"passages,omitempty"`
	Selection *Selection `json:"selection,omitempty"`
	// Notes and attachments sent along: attached by the app, linked from
	// the note, and added by the user.
	AutoIDs    []string `json:"autoIds,omitempty"`
	LinkIDs    []string `json:"linkIds,omitempty"`
	ContextIDs []string `json:"contextIds,omitempty"`
	// ThreadID makes the run a reply in a comment thread. Otherwise it is a
	// turn of the chat ConversationID, or of a new chat.
	ThreadID       string `json:"threadId,omitempty"`
	ConversationID string `json:"conversationId,omitempty"`
}

// Theme is how the app looks to the owner.
type Theme string

const (
	ThemeLight Theme = "light"
	ThemeDark  Theme = "dark"
)

// Selection is the part of the note a prompt is about.
type Selection struct {
	From  int    `json:"from"`
	To    int    `json:"to"`
	Quote string `json:"quote"`
}

// A passage number is local to one prompt. Offsets count UTF-16 units in
// the submitted Markdown, so repeated words can be edited independently.
type Passage struct {
	ID    int    `json:"id"`
	From  int    `json:"from"`
	To    int    `json:"to"`
	Quote string `json:"quote"`
}

// RunStarted is the answer of POST /api/ai/runs.
type RunStarted struct {
	ID string `json:"id"`
}

// RunEvent is one message of GET /api/ai/runs/{id}/events. The last one
// has Done set and carries the reply or the error.
type RunEvent struct {
	Actions  []VaultAction  `json:"actions,omitempty"`
	Delta    string         `json:"delta,omitempty"`
	Progress string         `json:"progress,omitempty"`
	Error    string         `json:"error,omitempty"`
	Done     bool           `json:"done,omitzero"`
	Reply    string         `json:"reply,omitempty"`
	Edits    []ProposedEdit `json:"edits,omitempty"`
	// Canvas asks the browser to look at a canvas. The run waits for its answer.
	Canvas *CanvasCall `json:"canvas,omitempty"`
}

// ProposedEdit replaces a range of the note the run was started with. The
// browser applies it only while Expected is still there.
type ProposedEdit struct {
	Layout      *BlockLayout `json:"layout,omitempty"`
	From        int          `json:"from"`
	To          int          `json:"to"`
	Expected    string       `json:"expected"`
	Replacement string       `json:"replacement"`
}

// BlockLayout is the displayed size of a picture, table or other block.
type BlockLayout struct {
	FullWidth    bool    `json:"fullWidth,omitzero"`
	Width        int     `json:"width,omitzero"`
	Height       int     `json:"height,omitzero"`
	WidthScale   float64 `json:"widthScale,omitzero"`
	HeightScale  float64 `json:"heightScale,omitzero"`
	EqualColumns bool    `json:"equalColumns,omitzero"`
	ColumnWidths []int   `json:"columnWidths,omitzero"`
	Reset        bool    `json:"reset,omitzero"`
}

// ChangeKind is what a FileChange does.
type ChangeKind string

const (
	ChangeKindEdit         ChangeKind = "edit"
	ChangeKindMove         ChangeKind = "move"
	ChangeKindCreateNote   ChangeKind = "create_note"
	ChangeKindCreateFolder ChangeKind = "create_folder"
	ChangeKindEditCanvas   ChangeKind = "edit_canvas"
	ChangeKindCreateCanvas ChangeKind = "create_canvas"
)

// FileChange is a change to another file of the vault, as the model asks
// for it.
type FileChange struct {
	Kind ChangeKind `json:"kind"`
	Path string     `json:"path"`
	// To is where a move goes.
	To string `json:"to,omitempty"`
	// Text is the Markdown of a new note.
	Text *string `json:"text,omitempty"`
}

// VaultAction is a FileChange that was checked against the vault, for the
// browser to apply. Entry is the file an edit or move starts from.
type VaultAction struct {
	FileChange `tstype:",extends"`
	Entry      *vault.Entry   `json:"entry,omitempty"`
	Edits      []ProposedEdit `json:"edits,omitempty"`
	Canvas     []CanvasEdit   `json:"canvas,omitempty"`
}

// Outcome is what became of the changes a run proposed.
type Outcome string

const (
	OutcomeApplied Outcome = "applied"
	OutcomeSkipped Outcome = "skipped"
	OutcomePartial Outcome = "partial"
)

// EditOutcome is the body and the answer of PUT /api/ai/runs/{id}/outcome:
// what the browser did with the proposed changes of a run.
type EditOutcome struct {
	Outcome Outcome `json:"outcome"`
}

// ChatMessage is one side of a turn in a note's chat.
type ChatMessage struct {
	vault.Message `tstype:",extends"`
	Passages      []Passage `json:"passages,omitempty"`
}

// Conversation is one chat about a note. GET /api/files/{id}/chat lists them.
type Conversation struct {
	ID       string        `json:"id"`
	Messages []ChatMessage `json:"messages"`
}

// ImageSource names a saved picture by the content the browser saw.
type ImageSource struct {
	ID   string `json:"id"`
	Hash string `json:"hash"`
}

// ImageRequest is the body of POST /api/ai/images, which answers with the
// picture itself. With a Source the picture is a changed copy of it.
type ImageRequest struct {
	Source *ImageSource `json:"source,omitempty"`
	Model  string       `json:"model,omitempty"`
	Prompt string       `json:"prompt"`
}

// ImageComment is the body of POST /api/ai/image-comment: the latest
// comment on a picture, with what was said and drawn before.
type ImageComment struct {
	Source  ImageSource  `json:"source"`
	Prompt  string       `json:"prompt"`
	Marks   []PlacedMark `json:"marks,omitempty"`
	History []Remark     `json:"history,omitempty"`
}

// Remark is one thing said in a discussion.
type Remark struct {
	Author string `json:"author"`
	Text   string `json:"text"`
}

// ImageDecision is the answer to a comment on a picture. Exactly one of
// Reply, Edit and Draw is set.
type ImageDecision struct {
	// Reply is an answer in words, which may be empty. Layout comes with it
	// when the answer is a new displayed size.
	Reply  *string      `json:"reply,omitzero"`
	Layout *BlockLayout `json:"layout,omitempty"`
	// Edit is a prompt for a changed copy, to send to POST /api/ai/images.
	Edit string   `json:"edit,omitempty"`
	Draw *Drawing `json:"draw,omitempty"`
}

// Point is a place on a picture. Both sides run from 0 to 1000.
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// MarkKind is one of the drawing tools in the editor.
type MarkKind string

const (
	MarkKindLine        MarkKind = "line"
	MarkKindArrow       MarkKind = "arrow"
	MarkKindRect        MarkKind = "rect"
	MarkKindEllipse     MarkKind = "ellipse"
	MarkKindPen         MarkKind = "pen"
	MarkKindHighlighter MarkKind = "highlighter"
	MarkKindText        MarkKind = "text"
)

// MarkColor is one of the editor's drawing colors.
type MarkColor string

const (
	MarkColorRed    MarkColor = "red"
	MarkColorOrange MarkColor = "orange"
	MarkColorYellow MarkColor = "yellow"
	MarkColorGreen  MarkColor = "green"
	MarkColorBlue   MarkColor = "blue"
	MarkColorPurple MarkColor = "purple"
	MarkColorBlack  MarkColor = "black"
	MarkColorWhite  MarkColor = "white"
)

// MarkSize is a width of the editor's drawing tools, or the size of a text.
type MarkSize string

const (
	MarkSizeThin   MarkSize = "thin"
	MarkSizeMedium MarkSize = "medium"
	MarkSizeThick  MarkSize = "thick"
)

// Mark is something to draw on a picture. The browser picks the color and
// size that are left out.
type Mark struct {
	Kind   MarkKind  `json:"kind"`
	Color  MarkColor `json:"color,omitzero"`
	Size   MarkSize  `json:"size,omitzero"`
	Points []Point   `json:"points"`
	Text   string    `json:"text,omitzero"`
}

// Drawing adds marks to a picture and removes earlier ones by their ID.
type Drawing struct {
	Marks  []Mark `json:"marks"`
	Remove []int  `json:"remove,omitzero"`
}

// A mark that is already on the picture, by its bounding box.
type PlacedMark struct {
	ID   int      `json:"id"`
	Kind MarkKind `json:"kind"`
	// Color is empty when it is not one of the palette.
	Color MarkColor `json:"color" tstype:"string"`
	From  Point     `json:"from"`
	To    Point     `json:"to"`
	Text  string    `json:"text,omitzero"`
}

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
// browser doesn't save. The answer goes to
// PUT /api/ai/runs/{id}/canvas/{call}.
type CanvasCall struct {
	ID string `json:"id"`
	// Entry is the file, or absent for a new canvas.
	Entry *vault.Entry `json:"entry,omitempty"`
	// Name is what to call a new canvas.
	Name  string       `json:"name,omitempty"`
	Edits []CanvasEdit `json:"edits,omitempty"`
	// All asks for every shape, and not only for the places of those that the
	// last edit changed.
	All bool `json:"all,omitzero"`
}

// CanvasResult is what the browser found.
type CanvasResult struct {
	// Error tells the model what is wrong with the last change.
	Error string `json:"error,omitempty"`
	// Path is where a new canvas will be.
	Path   string  `json:"path,omitempty"`
	Shapes []Shape `json:"shapes,omitempty"`
	// Problems are things that look wrong, such as boxes that overlap.
	Problems []string `json:"problems,omitempty"`
	// Picture is a PNG in Base64.
	Picture []byte `json:"picture,omitempty" tstype:"string"`
}

// EmojiRequest is the body of POST /api/ai/emoji.
type EmojiRequest struct {
	Query string `json:"query"`
}

// EmojiSuggestions is its answer, best first.
type EmojiSuggestions struct {
	Emoji []string `json:"emoji"`
}
