package vault

import "time"

type Entry struct {
	ID         string `json:"id"`
	Path       string `json:"path"`
	Kind       string `json:"kind"` // note, folder, asset
	Revision   int64  `json:"revision"`
	Hash       string `json:"hash"`
	Size       int64  `json:"size"`
	Deleted    bool   `json:"deleted,omitempty"`
	TrashGroup string `json:"trashGroup,omitempty"`
}

type Document struct {
	Entry
	Text    string   `json:"text"`
	Threads []Thread `json:"threads"`
}

type Message struct {
	ID     string    `json:"id"`
	Author string    `json:"author"`
	Text   string    `json:"text"`
	At     time.Time `json:"at"`
}

type Thread struct {
	ID           string    `json:"id"`
	DocumentID   string    `json:"documentId"`
	BaseRevision int64     `json:"baseRevision"`
	From         int       `json:"from"` // UTF-16 offsets into exact source
	To           int       `json:"to"`
	Quote        string    `json:"quote"`
	Visible      string    `json:"visible"`
	Prefix       string    `json:"prefix"`
	Suffix       string    `json:"suffix"`
	Status       string    `json:"status"` // open, resolved, detached
	UpdatedAt    time.Time `json:"updatedAt"`
	Messages     []Message `json:"messages"`
}

type Operation struct {
	OpID             string    `json:"opId"`
	DeviceID         string    `json:"deviceId"`
	DeviceSequence   int64     `json:"deviceSequence"`
	EntityID         string    `json:"entityId"`
	Kind             string    `json:"kind"` // create, edit, move, trash, restore, thread, asset
	FileKind         string    `json:"fileKind,omitempty"`
	Path             string    `json:"path,omitempty"`
	BaseRevision     int64     `json:"baseRevision"`
	ParentOpID       string    `json:"parentOpId,omitempty"`
	EditedAt         time.Time `json:"editedAt"`
	ClockOffsetMs    int64     `json:"clockOffsetMs,omitempty"`
	Text             string    `json:"text,omitempty"`
	BaseText         *string   `json:"baseText,omitempty"`
	Thread           *Thread   `json:"thread,omitempty"`
	EditMessageID    string    `json:"editMessageId,omitempty"`
	DeleteThread     bool      `json:"deleteThread,omitempty"`
	RestoreRevision  int64     `json:"restoreRevision,omitempty"`
	Data             []byte    `json:"-"`
	Source           string    `json:"-"`
	Strict           bool      `json:"-"`
	RestrictedFolder string    `json:"-"` // include implicit mutations in a scoped adapter's check
	Recursive        bool      `json:"-"`
	RequiredEntry    *Entry    `json:"-"` // adapter precondition for a linked or copied file
	RequestHash      string    `json:"-"` // trusted adapter's digest of the original request
}

type Receipt struct {
	OpID string `json:"opId"`
	Entry
	Cursor int64  `json:"cursor"`
	Merge  string `json:"merge,omitempty"`
	Text   string `json:"text,omitempty"`
}

type Revision struct {
	Entry
	BranchFrom  int64     `json:"branchFrom,omitzero"`
	At          time.Time `json:"at"`
	Source      string    `json:"source"`
	Actor       string    `json:"actor"`
	Merge       string    `json:"merge,omitempty"`
	Alternative *string   `json:"alternative,omitzero"`
	Text        string    `json:"text,omitempty"`
}

type Hit struct {
	ID      string `json:"id"`
	Path    string `json:"path"`
	Excerpt string `json:"excerpt"`
	From    int    `json:"from"`
}

// Tag is a tag as most notes spell it, with the notes that use it.
type Tag struct {
	Name  string   `json:"name"`
	Notes []string `json:"notes"`
}

type References struct {
	Inbound  []Hit `json:"inbound"`
	Outbound []Hit `json:"outbound"`
}
