package ai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"folio/internal/vault"
	"folio/internal/wire"
)

// A browser follows what runs do with server-sent events. It can have only a few
// connections to one server, so one stream takes all runs of a page.

// follower is a browser that follows a run.
type follower struct {
	*run
	id string
	// How many events it has.
	cursor int
	// The server started again since its last event, and so did the events.
	restarted bool
}

var errCursor = errors.New("Invalid event cursor.")

// follow starts to follow a run after the event with the ID last. It is nil when the run
// is not there.
func (s *Service) follow(id, last string) (*follower, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.runs[id]
	if r == nil || last == "" {
		return newFollower(r, id), nil
	}
	attempt, number, _ := strings.Cut(last, "-")
	n, err := strconv.Atoi(number)
	if err != nil || n < 0 || attempt == r.name && n > len(r.frames) {
		return nil, errCursor
	}
	f := newFollower(r, id)
	if f.restarted = attempt != r.name; !f.restarted {
		f.cursor = n
	}
	return f, nil
}

func newFollower(r *run, id string) *follower {
	if r == nil {
		return nil
	}
	return &follower{run: r, id: id}
}

// events streams what a run does. A browser that only watches, because it can't
// take the changes, says so with ?watching.
func (s *Service) events(w http.ResponseWriter, req *http.Request) {
	f, err := s.follow(req.PathValue("id"), req.Header.Get("Last-Event-ID"))
	if err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	if f == nil {
		wire.Fail(w, 404, "AI run expired or not found.")
		return
	}
	var taking []*follower
	if !req.URL.Query().Has("watching") {
		taking = append(taking, f)
	}
	s.stream(w, req, []*follower{f}, taking, "")
}

// allEvents streams what several runs do. The events of a run have its ID as their name.
// Each ?run= and ?watch= is the ID of a run, and after a comma that of the last event of it
// that the browser has.
func (s *Service) allEvents(w http.ResponseWriter, req *http.Request) {
	query := req.URL.Query()
	if n := len(query["run"]) + len(query["watch"]); n == 0 || n > 2*maxRuns {
		refuse(w, errRequest)
		return
	}
	var all, taking []*follower
	var gone strings.Builder
	for _, name := range []string{"run", "watch"} {
		for _, value := range query[name] {
			id, last, _ := strings.Cut(value, ",")
			if !vault.ValidID(id) {
				refuse(w, errRequest)
				return
			}
			f, err := s.follow(id, last)
			switch {
			case err != nil:
				wire.Fail(w, 400, err.Error())
				return
			case f == nil:
				fmt.Fprintf(&gone, "event: %s\ndata: {\"gone\":true}\n\n", id)
				continue
			case name == "run":
				taking = append(taking, f)
			}
			all = append(all, f)
		}
	}
	s.stream(w, req, all, taking, gone.String())
}

// stream sends the events of runs until all of them are over. Those that the browser can
// take the changes of count it until then.
func (s *Service) stream(w http.ResponseWriter, req *http.Request, all, taking []*follower, first string) {
	count := func(n int) {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, f := range taking {
			f.followers += n
		}
	}
	count(1)
	defer count(-1)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	out := http.NewResponseController(w)
	if _, err := io.WriteString(w, first); err != nil || out.Flush() != nil {
		return
	}

	ctx, end := context.WithCancel(req.Context())
	var readers sync.WaitGroup
	defer readers.Wait()
	defer end()
	events, over := make(chan string), make(chan struct{})
	name := func(f *follower) string {
		if req.PathValue("id") != "" {
			return ""
		}
		return "event: " + f.id + "\n"
	}
	for _, f := range all {
		readers.Go(func() { s.read(ctx, f, name(f), events) })
	}
	go func() {
		readers.Wait()
		close(over)
	}()
	keepalive := time.NewTicker(15 * time.Second)
	defer keepalive.Stop()
	for {
		var text string
		select {
		case text = <-events:
		case <-keepalive.C:
			text = ": keepalive\n\n"
		case <-over:
			return
		case <-ctx.Done():
			return
		}
		if _, err := io.WriteString(w, text); err != nil || out.Flush() != nil {
			return
		}
	}
}

// read gives the events of a run as text until it is over.
func (s *Service) read(ctx context.Context, f *follower, name string, to chan<- string) {
	var text strings.Builder
	if f.restarted {
		fmt.Fprintf(&text, "%sid: %s-0\ndata: {\"restarted\":true}\n\n", name, f.name)
	}
	for {
		s.mu.Lock()
		if !f.done {
			f.waiting()
		}
		frames, wake, done := slices.Clone(f.frames[f.cursor:]), f.wake, f.done
		for i, one := range frames {
			if one.call != "" && !f.waits(one.call) {
				frames[i].data = nil
			}
		}
		s.mu.Unlock()
		// Never hold the lifecycle lock across network I/O.
		for _, one := range frames {
			f.cursor++
			if one.data != nil {
				fmt.Fprintf(&text, "%sid: %s-%d\ndata: %s\n\n", name, f.name, f.cursor, one.data)
			}
		}
		if text.Len() > 0 {
			select {
			case to <- text.String():
				text.Reset()
			case <-ctx.Done():
				return
			}
		}
		if done {
			return
		}
		select {
		case <-wake:
		case <-ctx.Done():
			return
		}
	}
}
