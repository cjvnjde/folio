package server

import (
	"encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"strconv"
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
	"folio/internal/wire"
)

const (
	// A batch may carry the full text of a hundred notes.
	maxSyncBytes = 32 << 20
	maxBatch     = 100
	// How many receipts one request for changes returns.
	changesPageSize = 100
)

// apply runs an operation for the browser that sent the request.
func (s *Server) apply(r *http.Request, op vault.Operation) (vault.Receipt, error) {
	device := deviceID(r)
	if op.DeviceID != "" && op.DeviceID != device {
		return vault.Receipt{}, errDevice
	}
	op.DeviceID = device
	op.Source = vault.SourceBrowser
	if op.Assisted {
		op.Source = vault.SourceAssistant
	}
	return s.store.Apply(op)
}

// sync applies a batch in order and stops at the first operation the vault
// turns down. What came before it stays saved.
func (s *Server) sync(w http.ResponseWriter, r *http.Request) {
	var in SyncRequest
	if !wire.Read(w, r, &in, maxSyncBytes) {
		return
	}
	if len(in.Operations) == 0 || len(in.Operations) > maxBatch {
		wire.Fail(w, http.StatusBadRequest, "Send 1–100 operations")
		return
	}
	page := Page{Receipts: make([]vault.Receipt, 0, len(in.Operations))}
	for _, op := range in.Operations {
		if r.Context().Err() != nil {
			// The browser is gone, or the server stops. Then the browser sends the rest later.
			s.syncFailed(w, http.StatusServiceUnavailable, "The server is stopping. Try again.", op, page.Receipts)
			return
		}
		if op.Kind == vault.OpKindAsset {
			s.syncFailed(w, http.StatusBadRequest, "Use /api/assets", op, page.Receipts)
			return
		}
		receipt, err := s.apply(r, op)
		if err != nil {
			status, message := problemDetails(err)
			s.syncFailed(w, status, message, op, page.Receipts)
			return
		}
		page.Receipts = append(page.Receipts, receipt)
		page.Cursor = max(page.Cursor, receipt.Cursor)
	}
	wire.Write(w, http.StatusOK, page)
}

// syncFailed reports which operation stopped a batch and what was saved
// before it.
func (s *Server) syncFailed(w http.ResponseWriter, status int, message string, failed vault.Operation, saved []vault.Receipt) {
	purged, _ := s.store.Purged(failed.EntityID)
	if purged {
		message = "Item permanently deleted"
	}
	wire.Write(w, status, SyncFailure{Error: message, FailedOpID: failed.OpID, Receipts: saved, Purged: purged})
}

// drawn takes the browser's answer to a canvas event.
func (s *Server) drawn(w http.ResponseWriter, r *http.Request) {
	var result tools.CanvasResult
	if !wire.Read(w, r, &result, maxSyncBytes) {
		return
	}
	if !s.screens.Answer(r.PathValue("call"), result) {
		// Another browser was faster, or it took too long.
		wire.Fail(w, http.StatusNotFound, "Nobody waits for this any more")
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}

func (s *Server) restore(w http.ResponseWriter, r *http.Request) {
	var op vault.Operation
	if !wire.Read(w, r, &op, 8192) {
		return
	}
	op.Kind = vault.OpKindRestore
	op.EntityID = r.PathValue("id")
	receipt, err := s.apply(r, op)
	if err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, receipt)
}

func (s *Server) clearTrash(w http.ResponseWriter, r *http.Request) {
	if err := s.store.ClearTrash(); err != nil {
		problem(w, err)
		return
	}
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}

// changes pages through what happened in the vault after a cursor.
func (s *Server) changes(w http.ResponseWriter, r *http.Request) {
	after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if err != nil || after < 0 {
		wire.Fail(w, http.StatusBadRequest, "Invalid cursor")
		return
	}
	receipts, err := s.store.Changes(after, changesPageSize)
	if errors.Is(err, vault.ErrRefresh) {
		// The feed cannot replay from this cursor: read the tree again.
		wire.Fail(w, http.StatusGone, "Refresh manifest")
		return
	}
	if err != nil {
		problem(w, err)
		return
	}
	page := Page{Receipts: receipts, Cursor: after}
	if len(receipts) > 0 {
		page.Cursor = receipts[len(receipts)-1].Cursor
	}
	wire.Write(w, http.StatusOK, page)
}

// events tells the browser that something changed, as a server-sent event
// stream. Such an event carries no data: the browser asks /api/changes for it. An
// event named canvas is a tools.CanvasCall, which the browser answers, and one named
// tasks tells that a scheduled task started, ended or was turned on or off. The one
// named chats does the same for the list of chats, sizes for the sizes of blocks, folds for
// what is collapsed, and state for how the owner left the app.
func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	events, cancel := s.store.Subscribe()
	defer cancel()
	calls, leave := s.screens.Watch()
	defer leave()
	tasks, unwatch := s.ai.WatchTasks()
	defer unwatch()
	chats, ignore := s.ai.WatchChats()
	defer ignore()
	sizes, leaveSizes := s.sizes.changed.Watch()
	defer leaveSizes()
	folds, leaveFolds := s.store.WatchFolds()
	defer leaveFolds()
	state, leaveState := s.state.changed.Watch()
	defer leaveState()
	tick := time.NewTicker(20 * time.Second)
	defer tick.Stop()
	controller := http.NewResponseController(w)
	const changed, keepalive = "data: {}\n\n", ": keepalive\n\n"
	msg := changed
	for {
		if msg != "" {
			if _, err := io.WriteString(w, msg); err != nil || controller.Flush() != nil {
				return
			}
		}
		msg = ""
		select {
		case <-r.Context().Done():
			return
		case _, ok := <-events:
			if !ok {
				return
			}
			msg = changed
		case call := <-calls:
			data, err := json.Marshal(call)
			if err != nil {
				continue
			}
			msg = "event: canvas\ndata: " + string(data) + "\n\n"
		case <-tasks:
			msg = "event: tasks\ndata: {}\n\n"
		case <-chats:
			msg = "event: chats\ndata: {}\n\n"
		case <-sizes:
			msg = "event: sizes\ndata: {}\n\n"
		case <-folds:
			msg = "event: folds\ndata: {}\n\n"
		case <-state:
			msg = "event: state\ndata: {}\n\n"
		case <-tick.C:
			msg = keepalive
		}
		// A stream must not outlive the session it was opened with.
		if device, err := s.auth.device(r); err != nil || device == "" {
			return
		}
	}
}
