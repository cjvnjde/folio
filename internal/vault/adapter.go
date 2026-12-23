package vault

// Adapter is the part of an operation that a client can't send. The code that
// takes the client's request fills it in: the browser API, MCP or Git sync.
type Adapter struct {
	// Source is the browser if it is empty.
	Source Source
	// Data is the content of an attachment.
	Data []byte
	// RequestHash identifies the original request of an OpID, when the
	// operation itself differs each time that the request is sent again.
	RequestHash string

	// Strict refuses to merge: the entry must still be at BaseRevision.
	Strict bool
	// Recursive lets a strict operation move a folder to trash with its content.
	Recursive bool
	// RestrictedFolder is the only folder that the change may touch, also with
	// what follows from it, such as links in other notes.
	RestrictedFolder string
	// RequiredEntry is another file that must not have changed, for example the
	// one that the text links to.
	RequiredEntry *Entry
}
