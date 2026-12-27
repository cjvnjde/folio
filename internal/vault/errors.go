package vault

import "errors"

// The errors that a caller can tell apart with errors.Is. Any other error is a
// fault of the server or its disk: the same change can succeed later.
var (
	ErrNotFound = errors.New("vault item not found")
	ErrStale    = errors.New("revision changed; read the current version before retrying")
	// ErrRefresh means that the change feed no longer reaches back that far.
	ErrRefresh = errors.New("refresh manifest")
	// ErrRejected means that the change can't be saved the way it was sent.
	// The message says why.
	ErrRejected = errors.New("change rejected")

	// ErrOutside is an ErrRejected of a change that reaches beyond its RestrictedFolder.
	ErrOutside = reject("change crosses folder grant")

	errReuse       = reject("operation ID reused for a different request")
	errDiskChanged = errors.New("file changed during save")
)

// A rejection is an ErrRejected with its reason as the message.
type rejection string

func reject(reason string) error { return rejection(reason) }

func (r rejection) Error() string      { return string(r) }
func (rejection) Is(target error) bool { return target == ErrRejected }
