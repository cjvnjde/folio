package ai

import (
	"context"
	"errors"
	"log"
	"net/http"
	"runtime/debug"
	"sync/atomic"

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
	errTrashed  = requestError{409, "The note is in the trash."}
	errReused   = requestError{409, "Request ID already in use."}
	errLate     = requestError{409, "The answer is already there."}
	errAfter    = requestError{409, "The message before this one is gone. Open the chat again."}
	errBusy     = requestError{429, "Stop an active AI run before starting another."}
	errHistory  = requestError{500, "Chat history is unavailable."}
	errDisabled = requestError{503, "AI is not configured."}
	// For a panic, which the log of the server has.
	errFault = errors.New("Folio made a mistake during this request. Nothing was applied. The log of the server says more.")
)

// panics counts those that survive caught. A test looks at it, because a mistake
// in Folio must not pass for an ordinary failure there.
var panics atomic.Int32

// survive keeps a panic in a run, a task or their scheduler from ending Folio,
// and with it every other run and each open page. It logs the panic with its
// stack, and failed says what becomes of the work that it stopped. Call it with
// defer.
func survive(what string, failed func()) {
	r := recover()
	if r == nil {
		return
	}
	panics.Add(1)
	log.Printf("%s: panic: %v\n%s", what, r, debug.Stack())
	failed()
}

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
