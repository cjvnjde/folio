package server

import (
	"time"

	"folio/internal/ai"
	"folio/internal/vault"
)

// This file has the JSON bodies of the routes in routes.go that no other package
// has: see internal/wire. The browser's copy in web/src/api/wire is generated: run
// ./scripts/check.sh --fix after a change, and update contributing/api.md.

// LoginRequest is the body of POST /api/session.
type LoginRequest struct {
	Password string `json:"password"`
	// Remember keeps the session cookie for 30 days, not just until the browser closes.
	Remember bool `json:"remember,omitzero"`
}

// Session tells a signed-in browser who it is and how this server is set up.
type Session struct {
	VaultID   string `json:"vaultId"`
	OwnerID   string `json:"ownerId"`
	DeviceID  string `json:"deviceId"`
	VaultName string `json:"vaultName"`
	// ServerTime lets the browser estimate how far its own clock is off.
	ServerTime time.Time `json:"serverTime"`
	AI         ai.Config `json:"ai"`
	Theme      string    `json:"theme" tstype:"'system' | 'light' | 'dark'"`
	VimMode    bool      `json:"vimMode"`
	// Assets is the folder for new attachments, or empty to keep them beside the note.
	Assets string `json:"assets"`
	// UploadLimit is the largest attachment in bytes.
	UploadLimit int64 `json:"uploadLimit"`
}

// Tree is every entry of the vault, the trash included, with the change
// cursor it was read at.
type Tree struct {
	Entries []vault.Entry `json:"entries"`
	Cursor  int64         `json:"cursor"`
}

// DocumentsRequest is the body of POST /api/documents: 1–100 files to read.
type DocumentsRequest struct {
	IDs []string `json:"ids"`
}

// Version is a revision in a compact history. One save hardly differs from the
// next, so its text is only what is not in the version above it in the answer,
// which is the newer one.
type Version struct {
	vault.Revision `tstype:",extends"`
	// SharedStart and SharedEnd are the UTF-16 code units at the start and the end of
	// the text above that belong around this text. Without them the text is complete.
	SharedStart int `json:"sharedStart,omitzero"`
	SharedEnd   int `json:"sharedEnd,omitzero"`
}

// SyncRequest is the body of POST /api/sync: 1–100 operations, applied in order.
type SyncRequest struct {
	Operations []vault.Operation `json:"operations"`
}

// Page is a run of receipts in cursor order. From /api/changes the cursor is
// where to continue; from /api/sync it is the highest cursor among the
// receipts, which must not advance the pull cursor.
type Page struct {
	Receipts []vault.Receipt `json:"receipts"`
	Cursor   int64           `json:"cursor"`
}

// SyncFailure is the error body of POST /api/sync. Operations run one by
// one, so the ones before the failed one are already saved.
type SyncFailure struct {
	Error      string          `json:"error"`
	FailedOpID string          `json:"failedOpId"`
	Receipts   []vault.Receipt `json:"receipts"`
	// Purged says the item was permanently deleted, so retrying cannot help.
	Purged bool `json:"purged,omitzero"`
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

// KeptSize is the size of a block for all devices. Without Size, the block has its own again.
type KeptSize struct {
	// Entry is the ID of the note, or of a file on its own page.
	Entry string `json:"entry"`
	// ID is made up by the browser, and stays while the size and the place change.
	ID    string            `json:"id"`
	Place *vault.BlockPlace `json:"place,omitzero"`
	Size  *BlockSize        `json:"size,omitzero"`
}

// Sizes is what changed after a cursor, and the cursor to continue from. It is lower than the
// one that was asked for when the server has an older state, and then these are all sizes.
type Sizes struct {
	Sizes  []KeptSize `json:"sizes"`
	Cursor int64      `json:"cursor"`
}

// SizesChange is the body of POST /api/sizes. One with only a Place moves the size that is
// there. A change can be sent again.
type SizesChange struct {
	Changes []KeptSize `json:"changes"`
}

// FoldsChange is the body of POST /api/folds. A change can be sent again.
type FoldsChange struct {
	Changes []vault.KeptFold `json:"changes"`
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

// StateChanges is the body of POST /api/state. A change can be sent again.
type StateChanges struct {
	Changes []StateChange `json:"changes"`
}

// Words is what the owner added to the dictionary of the spell check, sorted.
type Words struct {
	Words []string `json:"words"`
}

// WordsChange is the body of POST /api/words. A word that is there already, or not there to
// be removed, is fine: a browser sends its change again when it got no answer.
type WordsChange struct {
	Add    []string `json:"add,omitzero"`
	Remove []string `json:"remove,omitzero"`
}

// Dictionary is one that the owner uploaded for the spell check. Its ID stands for its files:
// what an ID has never changes.
type Dictionary struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// DictionaryFiles is a dictionary of Hunspell, as UTF-8.
type DictionaryFiles struct {
	// Rules is the .aff file.
	Rules string `json:"rules"`
	// Words is the .dic file.
	Words string `json:"words"`
}

// NewDictionary is the body of POST /api/dictionaries.
type NewDictionary struct {
	Name  string `json:"name"`
	Rules string `json:"rules"`
	Words string `json:"words"`
}

// PushKey is what a browser needs to take notifications of this server.
type PushKey struct {
	Key string `json:"key"`
}

// PushDevice is where the push service of a browser takes notifications for it, and how
// to encrypt them. PUT /api/push
type PushDevice struct {
	Endpoint string `json:"endpoint"`
	Key      string `json:"key"`    // p256dh of the subscription
	Secret   string `json:"secret"` // its auth
}

// PushMessage is a notification, as web/public/notifications.js gets it.
type PushMessage struct {
	Title string `json:"title"`
	Text  string `json:"text"`
	// Path is the page that a click opens. A newer message about it takes the place of
	// the last.
	Path string `json:"path"`
}

// GitSyncRequest is the body of POST /api/git/sync.
type GitSyncRequest struct {
	// Confirm accepts the previewed remote changes that need the owner's approval.
	Confirm bool `json:"confirm,omitzero"`
}

// DocumentView is an Office file or an e-book to look at.
type DocumentView struct {
	Format string         `json:"format" tstype:"'docx' | 'xlsx' | 'pptx' | 'epub'"`
	Title  string         `json:"title,omitzero"`
	Parts  []DocumentPart `json:"parts"`
}

// DocumentPart is a slide, a chapter, a sheet, or what is below a heading of a Word file. Its
// place in the list is the page of a search hit.
type DocumentPart struct {
	Name string `json:"name,omitzero"`
	// Level is that of the heading in a Word file, from 1.
	Level int `json:"level,omitzero"`
	// HTML has only plain elements. The source of a picture is its name in the document. A
	// slide has its title only in the name, and its pictures beside.
	HTML     string            `json:"html,omitzero"`
	Pictures []DocumentPicture `json:"pictures,omitzero"`
	// Notes are those of the speaker, as HTML.
	Notes  string `json:"notes,omitzero"`
	Hidden bool   `json:"hidden,omitzero"`
	// Columns are the letters of the columns of a sheet.
	Columns []string   `json:"columns,omitzero"`
	Rows    []SheetRow `json:"rows,omitzero"`
	// More says that the sheet has more than its rows and columns here.
	More bool `json:"more,omitzero"`
}

// DocumentPicture is a picture of a slide, with its size there in pixels.
type DocumentPicture struct {
	Name   string `json:"name"`
	Alt    string `json:"alt,omitzero"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// SheetRow is a row of a sheet that has something in it. The empty cells at its end are left out.
type SheetRow struct {
	Number int      `json:"number"`
	Cells  []string `json:"cells"`
}
