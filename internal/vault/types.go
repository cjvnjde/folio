package vault

import "time"

// The types in this file are what the store hands to its adapters, and the
// JSON the browser and MCP clients see. The browser's copy in web/src/api/wire
// is generated from it: run ./scripts/check.sh --fix after a change, and update
// contributing/api.md.

// Kind is what an entry of the vault is.
type Kind string

const (
	KindNote   Kind = "note"
	KindFolder Kind = "folder"
	KindAsset  Kind = "asset"
)

// Entry is a note, folder or attachment and the state of its file.
type Entry struct {
	ID   string `json:"id"`
	Path string `json:"path"`
	Kind Kind   `json:"kind"`
	// Revision grows by one with every accepted change of this entry.
	Revision int64  `json:"revision"`
	Hash     string `json:"hash"`
	Size     int64  `json:"size"`
	// Width and Height are how large a picture is shown, in pixels. They are missing for
	// other files, and for a picture that Folio can't measure, such as an SVG.
	Width  int `json:"width,omitzero"`
	Height int `json:"height,omitzero"`
	// EditedAt is when somebody last changed the content. Moves, comments and
	// links that Folio corrected don't count. A folder has the time it was made.
	// It is missing in what a browser stored before Folio kept it.
	EditedAt time.Time `json:"editedAt,omitzero"`
	// Deleted entries are in the trash. They keep their path.
	Deleted bool `json:"deleted,omitzero"`
	// TrashGroup is shared by entries that were trashed together.
	TrashGroup string `json:"trashGroup,omitempty"`
	// DeletedAt is when the entry went to the trash.
	DeletedAt time.Time `json:"deletedAt,omitzero"`
}

// Document is a note with its Markdown and comment threads.
type Document struct {
	Entry   `tstype:",extends"`
	Text    string   `json:"text"`
	Threads []Thread `json:"threads"`
}

// Message is one comment in a thread.
type Message struct {
	ID     string    `json:"id"`
	Author string    `json:"author"`
	Text   string    `json:"text"`
	At     time.Time `json:"at"`
}

// ThreadStatus says whether a thread still needs attention. A detached
// thread lost the text it was anchored to.
type ThreadStatus string

const (
	ThreadStatusOpen     ThreadStatus = "open"
	ThreadStatusResolved ThreadStatus = "resolved"
	ThreadStatusDetached ThreadStatus = "detached"
)

// Thread is a discussion anchored to a passage of a note.
type Thread struct {
	ID           string `json:"id"`
	DocumentID   string `json:"documentId"`
	BaseRevision int64  `json:"baseRevision"`
	// From and To are UTF-16 offsets into the exact source.
	From      int          `json:"from"`
	To        int          `json:"to"`
	Quote     string       `json:"quote"`
	Visible   string       `json:"visible"`
	Prefix    string       `json:"prefix"`
	Suffix    string       `json:"suffix"`
	Status    ThreadStatus `json:"status"`
	UpdatedAt time.Time    `json:"updatedAt"`
	Messages  []Message    `json:"messages"`
}

// BlockPlace tells which block of a note a size belongs to.
type BlockPlace struct {
	// Kind is what the block is, as web/src/editor/render names it.
	Kind string `json:"kind"`
	// From and To are where it was when the browser last saw it. They count a line break as
	// one character.
	From int `json:"from"`
	To   int `json:"to"`
	// File is the name of the file that the block shows. Others have Start, the text that they
	// begin with. Nth is how many blocks above have the same. An older version of the app
	// knew none of them.
	File  *string `json:"file,omitzero"`
	Start *string `json:"start,omitzero"`
	Nth   *int    `json:"nth,omitzero"`
}

// BlockSize is how large the owner made a block. A side that is 0 follows from the other one.
type BlockSize struct {
	Width  int `json:"width"`
	Height int `json:"height"`
	// FullWidth makes it as wide as the page, whatever Width was at that time.
	FullWidth bool `json:"fullWidth,omitzero"`
	// Columns are the widths of those of a table.
	Columns []int `json:"columns,omitzero"`
}

// BlockLayout is a requested change to the displayed size of a picture, table or other block.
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

// Valid reports whether the requested layout options are self-consistent and within bounds.
func (l BlockLayout) Valid() bool {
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

// KeptSize is the size of a block for all devices. Without Size, the block has its own again.
type KeptSize struct {
	// Entry is the ID of the note, or of a file on its own page.
	Entry string `json:"entry"`
	// ID is made up by the browser or server, and stays while the size and the place change.
	ID    string      `json:"id"`
	Place *BlockPlace `json:"place,omitzero"`
	Size  *BlockSize  `json:"size,omitzero"`
}

// Sizes is what changed after a cursor, and the cursor to continue from. It is lower than the
// one that was asked for when the server has an older state, and then these are all sizes.
type Sizes struct {
	Sizes  []KeptSize `json:"sizes"`
	Cursor int64      `json:"cursor"`
}

// Fold tells whether a section of a note shows other than its Markdown says: a heading
// that is collapsed, a collapsible block that was opened, or closed if it starts open, and
// long code that shows all of its lines.
type Fold struct {
	// Section is made from the title of the section, or from the first lines of the code.
	Section string `json:"section"`
	Turned  bool   `json:"turned"`
}

// KeptFold is one of a note, the same on all devices.
type KeptFold struct {
	// Entry is the ID of the note.
	Entry string `json:"entry"`
	Fold  `tstype:",extends"`
}

// Folds is what changed after a cursor, or without one all that is turned, and the cursor
// to continue from. It is lower than the one that was asked for when the server has an older
// state, and then this is all of them too.
type Folds struct {
	Folds  []KeptFold `json:"folds"`
	Cursor int64      `json:"cursor"`
}

// KeptState is something about the app that is the same on all devices, such as an open folder.
type KeptState struct {
	Name string `json:"name"`
	// Entry is the ID of the file or folder that it belongs to, if any.
	Entry string `json:"entry,omitzero"`
	// Value is JSON that only the browser reads. Without one, the app shows its default.
	Value *string `json:"value,omitzero"`
}

// AppState is what changed after a cursor, or without one all that is kept, and the cursor to
// continue from. It is lower than the one that was asked for when the server has an older
// state, and then this is all of it too.
type AppState struct {
	State  []KeptState `json:"state"`
	Cursor int64       `json:"cursor"`
}

// StateChange is what a device chose.
type StateChange struct {
	KeptState `tstype:",extends"`
	// Age is how many milliseconds ago that was. So the clock of the device doesn't matter.
	Age int64 `json:"age"`
}

// OpKind is what an operation does.
type OpKind string

const (
	OpKindCreate  OpKind = "create"
	OpKindEdit    OpKind = "edit"
	OpKindMove    OpKind = "move"
	OpKindTrash   OpKind = "trash"
	OpKindRestore OpKind = "restore"
	OpKindThread  OpKind = "thread"
	OpKindAsset   OpKind = "asset"
	// The store's own record of a change made to the files directly.
	opKindExternal OpKind = "external"
)

// Source is the way a change reached the vault.
type Source string

const (
	SourceBrowser Source = "browser"
	// The owner's browser made what the assistant proposed.
	SourceAssistant Source = "assistant"
	// A scheduled task ran on the server.
	SourceTask Source = "task"
	SourceMCP  Source = "mcp"
	SourceGit  Source = "git"
	// Someone changed the files themselves.
	SourceExternal Source = "external"
	// The daily cleanup moved a file to the trash that nothing mentions.
	SourceCleanup Source = "cleanup"
)

// inBrowser tells whether a device of the owner sent the change.
func (s Source) inBrowser() bool { return s == SourceBrowser || s == SourceAssistant }

// Operation is one change a client asks for. It can be retried safely: the
// store answers a repeated OpID with the first receipt.
type Operation struct {
	OpID            string    `json:"opId"`
	DeviceID        string    `json:"deviceId"`
	DeviceSequence  int64     `json:"deviceSequence"`
	EntityID        string    `json:"entityId"`
	Kind            OpKind    `json:"kind"`
	FileKind        Kind      `json:"fileKind,omitempty"`
	Path            string    `json:"path,omitempty"`
	BaseRevision    int64     `json:"baseRevision"`
	ParentOpID      string    `json:"parentOpId,omitempty"`
	EditedAt        time.Time `json:"editedAt"`
	ClockOffsetMs   int64     `json:"clockOffsetMs,omitzero"`
	Text            string    `json:"text,omitempty"`
	BaseText        *string   `json:"baseText,omitempty"`
	Thread          *Thread   `json:"thread,omitempty"`
	EditMessageID   string    `json:"editMessageId,omitempty"`
	DeleteThread    bool      `json:"deleteThread,omitzero"`
	RestoreRevision int64     `json:"restoreRevision,omitzero"`
	// Assisted tells that the assistant wrote some of the text, so that it is not
	// taken for the owner's own words.
	Assisted bool `json:"assisted,omitzero"`
	// Seen is the cursor of the files that the client showed when it made the change, so that
	// the server knows which file or folder a path in it means. Without it, the server takes
	// the cursor of the revision that the change builds on.
	Seen    int64 `json:"seen,omitzero"`
	Adapter `json:"-"`
}

// Receipt is the outcome of an accepted operation: the entry as it is now.
type Receipt struct {
	OpID  string `json:"opId"`
	Entry `tstype:",extends"`
	// Cursor is the position of this change in the vault's change feed.
	Cursor int64  `json:"cursor"`
	Merge  string `json:"merge,omitempty"`
	// Text is the note as it was saved. The change feed leaves it out.
	Text string `json:"text,omitempty"`
}

// Revision is an earlier state of an entry.
type Revision struct {
	Entry       `tstype:",extends"`
	BranchFrom  int64     `json:"branchFrom,omitzero"`
	At          time.Time `json:"at"`
	Source      Source    `json:"source"`
	Actor       string    `json:"actor"`
	Merge       string    `json:"merge,omitempty"`
	Alternative *string   `json:"alternative,omitzero"` // Empty text is a restorable alternative.
	// Text is that of a note, or of an attachment that is known to be text.
	Text string `json:"text,omitempty"`
}

// Hit is a place in a note or indexed PDF that a search, tag or link points to.
type Hit struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Excerpt string `json:"excerpt"`
	From    int    `json:"from"`
	// Page is the page of a PDF, or the slide, chapter, sheet, cell or section of another
	// document, from 1. A note has none.
	Page int `json:"page,omitzero"`
	// Semantic reports that a hit was surfaced by semantic similarity rather than
	// matching every word literally.
	Semantic bool `json:"semantic,omitzero"`
}

// Tag is a tag as most notes spell it, with the notes that use it.
type Tag struct {
	Name  string   `json:"name"`
	Notes []string `json:"notes"`
}

// References are the links into and out of a note.
type References struct {
	Inbound  []Hit `json:"inbound"`
	Outbound []Hit `json:"outbound"`
}

// SearchIndexStats reports offline lexical index counts for notes, PDFs, and rich documents.
type SearchIndexStats struct {
	Notes       int `json:"notes"`
	PDFs        int `json:"pdfs"`
	PDFPages    int `json:"pdfPages"`
	PDFPending  int `json:"pdfPending"`
	Docs        int `json:"docs,omitzero"`
	DocsPending int `json:"docsPending,omitzero"`
}
