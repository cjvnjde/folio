package ai

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/cenkalti/backoff/v5"
)

// Every request for text goes through complete. A provider that is busy or gone for a
// moment must not end long work: what a run found out so far would be lost, and the
// owner may have closed the app.

const (
	// How often Folio asks again, with longer and longer pauses. That takes about ten
	// minutes, unless the provider says how long to wait.
	maxTries = 14
	// The longest pause, in first ones.
	longPause = 30
	// Then the provider is not just busy. Work of an owner who closed the app goes on
	// waiting: about five minutes between two tries, for a day.
	outagePause = 150
	outageLasts = 24 * 60 * 30
	// An answer that is broken, or never comes, does the same again more often than not.
	brokenTries = 3
	// Many models say in a sentence or two what they do next, and then call a tool. That is
	// no answer, and would show only for a moment. So a text that is shorter than this, in
	// bytes, waits until it is clear that no call follows, but not longer than remarkTime.
	longRemark = 400
	remarkTime = 1500 * time.Millisecond
)

// trouble is a problem of the provider that can pass.
type trouble struct {
	err   error
	since time.Time
	// Next is when Folio asks again.
	next time.Time
	// The provider had this problem for longer than usual.
	outage bool
}

// askFor is complete for a run, which tells the owner of problems.
func (s *Service) askFor(ctx context.Context, w *work, q completionRequest, stream func(string)) (completion, error) {
	w.said = nil
	shown := 0
	show := func(end int) {
		if end <= shown {
			return
		}
		if w.so.gone && w.so.text != "" {
			stream(w.so.text)
		}
		w.so.gone = false
		stream(string(w.said[shown:end]))
		shown = end
	}
	// The next part of a long answer is no remark.
	canCall := s.remark > 0 && len(q.Tools) > 0 && q.Choice != "none" && w.so.text == ""
	var mu sync.Mutex // guards all of this, because the wait ends while the model writes
	held := canCall
	var attempt int
	var wait *time.Timer
	heard := stream
	if stream != nil {
		heard = func(delta string) {
			mu.Lock()
			defer mu.Unlock()
			w.said = append(w.said, delta...)
			if shown == 0 {
				if !w.so.begun(string(w.said)) {
					return
				}
				w.said = []byte(w.so.next(string(w.said)))
			}
			if held && len(w.said) < longRemark {
				if wait == nil {
					gen := attempt
					wait = time.AfterFunc(s.remark, func() {
						mu.Lock()
						defer mu.Unlock()
						if held && gen == attempt {
							held = false
							show(w.sure())
						}
					})
				}
				return
			}
			held = false
			show(w.sure())
		}
		q.calling = func() {
			mu.Lock()
			defer mu.Unlock()
			held = false // It was a remark, so it never shows.
		}
	}
	kind := "chat"
	switch {
	case w.target != nil:
		kind = "task"
	case w.ThreadID != "":
		kind = "comment"
	}
	ctx = withLogMeta(ctx, logMeta{
		Kind:           kind,
		Model:          q.Model,
		RequestID:      w.ID,
		ConversationID: w.ConversationID,
		DocumentID:     w.DocumentID,
	})
	out, err := s.complete(ctx, q, heard, func(t trouble) {
		mu.Lock()
		defer mu.Unlock()
		if wait != nil {
			wait.Stop()
		}
		attempt++
		w.said, shown, w.so.gone, held, wait = nil, 0, true, canCall, nil
		if !t.outage {
			w.report("The AI provider has a problem. Trying again…")
			return
		}
		var code string
		if status, ok := errors.AsType[statusError](t.err); ok {
			code = fmt.Sprintf(" (HTTP %d)", status.code)
		}
		clock := func(at time.Time) string { return at.In(w.now.Location()).Format("15:04") }
		w.report("No answer from the AI provider since " + clock(t.since) + code + ". Next try at " + clock(t.next) + "…")
	})
	mu.Lock()
	defer mu.Unlock()
	attempt++
	held = false
	if wait != nil {
		wait.Stop()
	}
	if err == nil {
		if stream != nil && len(out.ToolCalls) == 0 && out.Cut != cutCall {
			if shown == 0 {
				w.said = []byte(w.so.next(string(w.said)))
			}
			if out.Cut == cutText {
				show(w.sure())
			} else {
				show(len(w.said))
			}
		}
		w.said = nil
	}
	return out, err
}

// sure is how much of what the model said stays in any case. The last word goes away when
// the answer is cut off after it.
func (w *work) sure() int {
	return len(w.said) - openWord(string(w.said[max(0, len(w.said)-1024):]))
}

// complete asks the provider, and asks again while it has a problem that can pass.
// It calls again before that, so that the text of a broken answer can go away.
func (s *Service) complete(ctx context.Context, q completionRequest, stream func(string), again func(trouble)) (completion, error) {
	begun := false
	return retry(ctx, s.pause, func() (completion, error) {
		p, raw, err := s.providerFor(q.Model)
		if err != nil {
			return completion{}, err
		}
		req := q
		req.Model = raw
		callCtx := withLogMeta(ctx, logMeta{Model: raw})
		out, err := p.complete(callCtx, req, stream)
		if begun = out.begun; err == nil && out.Used == (used{}) {
			out.Used = guess(req, out)
		}
		if err == nil && out.Cut != "" && !q.parts {
			err = errIncomplete
		}
		return out, err
	}, func() bool {
		// An answer that breaks off again and again costs something each time.
		return q.patient && !begun
	}, again)
}

// retry repeats a request to the provider while passes says that it can help. It goes on
// with that through an outage if patient says so.
func retry[T any](ctx context.Context, pause time.Duration, ask func() (T, error), patient func() bool, again func(trouble)) (T, error) {
	pauses := backoff.NewExponentialBackOff()
	pauses.InitialInterval, pauses.Multiplier, pauses.MaxInterval = pause, 2, longPause*pause
	broken, tries, began := 0, 0, time.Now()
	var last error
	out, err := backoff.Retry(ctx, func() (T, error) {
		var out T
		out, last = ask()
		if last == nil {
			return out, nil
		}
		if last == errIncomplete || last == errTimeout {
			broken++
		}
		if ctx.Err() != nil || !passes(last) || broken == brokenTries {
			return out, backoff.Permanent(last)
		}
		if tries++; tries >= maxTries {
			if patient == nil || !patient() || time.Since(began) > outageLasts*pause {
				return out, backoff.Permanent(last)
			}
			pauses.MaxInterval = outagePause * pause
		}
		if status, ok := errors.AsType[statusError](last); ok && status.wait > 0 {
			return out, &backoff.RetryAfterError{Duration: status.wait}
		}
		return out, last
	}, backoff.WithBackOff(pauses), backoff.WithMaxTries(0), backoff.WithMaxElapsedTime(0), backoff.WithNotify(func(_ error, wait time.Duration) {
		if again != nil {
			again(trouble{last, began, time.Now().Add(wait), tries >= maxTries})
		}
	}))
	if err != nil && last != nil && ctx.Err() == nil {
		// Not that of the library, which says how it gave up.
		err = last
	}
	return out, err
}

// passes tells whether the same request can work a little later.
func passes(err error) bool {
	if status, ok := errors.AsType[statusError](err); ok {
		switch status.code {
		case http.StatusRequestTimeout, http.StatusConflict, http.StatusTooEarly, http.StatusTooManyRequests:
			return true
		}
		return status.code >= 500 && status.code != http.StatusNotImplemented
	}
	return err == errTimeout || err == errProvider || err == errCut || err == errIncomplete
}

// used is what one request took, in tokens.
type used struct {
	Read    int `json:"read,omitzero"`    // by the model, with what comes from the cache
	Cached  int `json:"cached,omitzero"`  // of those, from the cache
	Kept    int `json:"kept,omitzero"`    // of those, put into the cache for a price
	Written int `json:"written,omitzero"` // by the model, with its thinking
	// Cost is in US dollars. Billed tells that the provider said so.
	Cost   float64 `json:"cost,omitzero"`
	Billed bool    `json:"billed,omitzero"`
}
