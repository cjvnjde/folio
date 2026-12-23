package tools

import (
	"context"
	"crypto/rand"
	"sync"
	"time"

	"folio/internal/offset"
)

// Screens are the browsers in which the owner has Folio open. They draw canvases
// for callers that no browser started, such as MCP clients.
type Screens struct {
	timeout time.Duration

	mu      sync.Mutex
	open    map[chan CanvasCall]struct{}
	waiting map[string]chan CanvasResult
}

// A browser that draws its first canvas also has to load the code for it.
const drawTimeout = 45 * time.Second

// NewScreens starts without any browser.
func NewScreens() *Screens {
	return &Screens{timeout: drawTimeout, open: map[chan CanvasCall]struct{}{}, waiting: map[string]chan CanvasResult{}}
}

// Watch gives a browser the calls until it calls the returned function.
func (s *Screens) Watch() (<-chan CanvasCall, func()) {
	calls := make(chan CanvasCall, 8)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.open[calls] = struct{}{}
	return calls, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.open, calls)
	}
}

// Answer takes what a browser found, and tells whether somebody waits for it.
// All browsers get a call, and the first answer counts.
func (s *Screens) Answer(id string, result CanvasResult) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	answer, ok := s.waiting[id]
	if ok {
		answer <- result
		delete(s.waiting, id)
	}
	return ok
}

// ErrNoAnswer is what a model learns when a browser takes too long.
var ErrNoAnswer = problem("no_browser", "The app did not open the canvas in time. Finish without it.")

// Ask shows a canvas to the browsers and waits for the first answer.
func (s *Screens) Ask(ctx context.Context, call CanvasCall) (CanvasResult, error) {
	call.ID = rand.Text()
	answer := make(chan CanvasResult, 1)
	s.mu.Lock()
	asked := 0
	for calls := range s.open {
		select {
		case calls <- call:
			asked++
		default: // it is still busy with earlier calls
		}
	}
	if asked > 0 {
		s.waiting[call.ID] = answer
	}
	s.mu.Unlock()
	if asked == 0 {
		return CanvasResult{}, problem("no_browser", "Only the app can read and draw a canvas. Ask the owner to open Folio in a browser, then try again.")
	}
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.waiting, call.ID)
	}()
	select {
	case result := <-answer:
		return result, result.Problem()
	case <-ctx.Done():
		return CanvasResult{}, ctx.Err()
	case <-time.After(s.timeout):
		return CanvasResult{}, ErrNoAnswer
	}
}

// Problem is what the browser found wrong with a call.
func (r CanvasResult) Problem() error {
	if r.Error == "" {
		return nil
	}
	return problem("invalid_shape", offset.Left(r.Error, 1024))
}
