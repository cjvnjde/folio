package ai

import (
	"context"
	"errors"
	"net/http"

	"folio/internal/wire"
)

// A requestError refuses a request with an HTTP status and a message that the
// browser shows to the owner. During a run only the message is used.
type requestError struct {
	status  int
	message string
}

func (e requestError) Error() string { return e.message }

var (
	errRequest  = requestError{400, "Invalid AI request, document, or scope."}
	errContext  = requestError{400, "Choose up to six distinct live files. This attachment may be unavailable or too large to read."}
	errSnapshot = requestError{409, "The editor snapshot or selection no longer matches. Sync and send again."}
	errReused   = requestError{409, "Request ID already in use."}
	errHistory  = requestError{500, "Chat history is unavailable."}
	errDisabled = requestError{503, "AI is not configured."}
)

// refuse answers a request that cannot be served.
func refuse(w http.ResponseWriter, err error) {
	if e, ok := errors.AsType[requestError](err); ok {
		wire.Fail(w, e.status, e.message)
		return
	}
	wire.Fail(w, http.StatusInternalServerError, "The AI request failed.")
}

// refuseProvider answers a request that the provider did not serve.
func refuseProvider(ctx context.Context, w http.ResponseWriter, err error) {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		err = errTimeout
	}
	wire.Fail(w, http.StatusBadGateway, err.Error())
}
