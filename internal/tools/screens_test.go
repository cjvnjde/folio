package tools

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

func TestTheFirstBrowserToAnswerCounts(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := NewScreens()
		var none *Problem
		if _, err := s.Ask(t.Context(), CanvasCall{}); !errors.As(err, &none) || none.Code != "no_browser" {
			t.Fatalf("asked without a browser: %v", err)
		}
		first, leave := s.Watch()
		second, leaveToo := s.Watch()
		defer leaveToo()
		go func() {
			a, b := <-first, <-second
			if a.ID == "" || a.ID != b.ID || !a.All {
				t.Errorf("different calls: %+v and %+v", a, b)
			}
			if !s.Answer(a.ID, CanvasResult{File: "one"}) || s.Answer(b.ID, CanvasResult{File: "two"}) {
				t.Error("took another answer than the first one")
			}
		}()
		if seen, err := s.Ask(t.Context(), CanvasCall{All: true}); err != nil || seen.File != "one" {
			t.Fatalf("got %+v, %v", seen, err)
		}

		go func() { s.Answer((<-second).ID, CanvasResult{Error: "No such shape."}) }()
		var wrong *Problem
		if _, err := s.Ask(t.Context(), CanvasCall{}); !errors.As(err, &wrong) || wrong.Message != "No such shape." {
			t.Fatalf("lost what the browser found wrong: %v", err)
		}
		// A page that went away is not asked again.
		leave()
		<-first
		go func() { s.Answer((<-second).ID, CanvasResult{}) }()
		if _, err := s.Ask(t.Context(), CanvasCall{}); err != nil || len(first) != 0 {
			t.Fatalf("asked a closed page: %v", err)
		}
	})
}

func TestABrowserThatDoesNotAnswerHoldsNothingUp(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		s := NewScreens()
		calls, leave := s.Watch()
		defer leave()
		if _, err := s.Ask(t.Context(), CanvasCall{}); !errors.Is(err, ErrNoAnswer) {
			t.Fatalf("got %v", err)
		}
		if s.Answer((<-calls).ID, CanvasResult{}) {
			t.Fatal("took an answer that nobody waits for")
		}
		ctx, cancel := context.WithTimeout(t.Context(), time.Second)
		defer cancel()
		if _, err := s.Ask(ctx, CanvasCall{}); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("went on without its caller: %v", err)
		}
	})
}
