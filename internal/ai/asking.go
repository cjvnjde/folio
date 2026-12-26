package ai

import (
	"context"
	"errors"
	"net/http"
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
	// An answer that is broken, or never comes, does the same again more often than not.
	brokenTries = 3
)

// complete asks the provider, and asks again while it has a problem that can pass.
// It calls again before that, so that the text of a broken answer can go away.
func (s *Service) complete(ctx context.Context, q completionRequest, stream func(string), again func()) (completion, error) {
	return retry(ctx, s.pause, func() (completion, error) {
		out, err := s.provider.complete(ctx, q, stream)
		if err == nil && out.Used == (used{}) {
			out.Used = guess(q, out)
		}
		return out, err
	}, again)
}

// retry repeats a request to the provider while passes says that it can help.
func retry[T any](ctx context.Context, pause time.Duration, ask func() (T, error), again func()) (T, error) {
	pauses := backoff.NewExponentialBackOff()
	pauses.InitialInterval, pauses.Multiplier, pauses.MaxInterval = pause, 2, longPause*pause
	broken := 0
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
		if status, ok := errors.AsType[statusError](last); ok && status.wait > 0 {
			return out, &backoff.RetryAfterError{Duration: status.wait}
		}
		return out, last
	}, backoff.WithBackOff(pauses), backoff.WithMaxTries(maxTries), backoff.WithMaxElapsedTime(0), backoff.WithNotify(func(error, time.Duration) {
		if again != nil {
			again()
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
