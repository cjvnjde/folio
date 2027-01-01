package ai

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net/http"
	"strings"
	"time"
)

// Every provider sends its answer as a stream of events. This is the only reader for that: it has
// the limits of time and size, and knows when an answer is whole. A protocol only says what one
// event means.

// patience is how long a provider may take for an answer.
type patience struct {
	// How long an answer may stay silent. A model can think for minutes, and not
	// every provider says so meanwhile.
	silence time.Duration
	// How long it may do nothing but say that it still works. OpenRouter does that for as
	// long as the connection is open, also when nobody works on the answer any more.
	wordless time.Duration
}

var usualPatience = patience{silence: 15 * time.Minute, wordless: time.Hour}

// The number of tokens comes after the answer. Some servers neither send it nor end
// the stream.
const countingTime = 3 * time.Second

// The most that an answer takes with all that a provider sends around its text, such as the thoughts
// of a model, the numbers of its tokens and the signs that it is still there.
const maxAnswer = 128 << 20

// events is how a protocol writes an answer.
type events struct {
	// event takes one event of the stream, and tells whether nothing follows that matters.
	event func(data []byte) (last bool, err error)
	// whole takes an answer in one piece. Some compatible servers ignore stream: true.
	whole func(data []byte) error
	// marked is for a protocol with [DONE] at the end of each answer. In the others only some
	// proxies send that, and it doesn't say that the answer is whole.
	marked bool
}

// A listener hears the text of an answer as it comes, and when it ends with a call. Either
// can be nil.
type listener struct {
	text    func(string)
	calling func()
}

// answer sends a request with send and puts its answer together, which has up to maxOutput bytes.
func (p patience) answer(ctx context.Context, maxOutput int, to listener, send func(context.Context) (*http.Response, error), protocol func(*assembly) events) (completion, error) {
	ctx, stop := context.WithCancelCause(ctx)
	defer stop(nil)
	silent := time.AfterFunc(p.silence, func() { stop(errTimeout) })
	defer silent.Stop()
	wordless := time.AfterFunc(p.wordless, func() { stop(errTimeout) })
	defer wordless.Stop()
	var out completion
	res, err := send(ctx)
	if err == nil {
		defer res.Body.Close()
		heard := readerFunc(func(b []byte) (int, error) {
			n, err := res.Body.Read(b)
			silent.Reset(p.silence)
			return n, err
		})
		var begun bool
		a := &assembly{remaining: maxOutput, to: to, said: func() {
			begun = true
			wordless.Reset(p.wordless)
		}}
		// The longest line has all of the text, with each byte written as \u0000.
		out, err = a.read(heard, res.Header.Get("Content-Type"), maxOutput*6+128<<10, protocol(a), func() {
			time.AfterFunc(countingTime, func() { stop(nil) })
		})
		out.begun = begun
	}
	if err != nil && context.Cause(ctx) == errTimeout {
		err = errTimeout
	}
	return out, err
}

// read puts an answer together from a stream with lines of up to so many bytes. It calls finished
// when the answer is whole, and only the number of tokens can follow.
func (a *assembly) read(r io.Reader, contentType string, line int, from events, finished func()) (_ completion, err error) {
	body := &answerBody{r: r, left: maxAnswer}
	defer func() { err = body.why(err) }()
	if strings.HasPrefix(contentType, "application/json") {
		data, err := io.ReadAll(io.LimitReader(body, int64(line)))
		if err != nil {
			return completion{}, errCut
		}
		if err := from.whole(data); err != nil {
			return completion{}, err
		}
		return a.completion()
	}
	scan := bufio.NewScanner(body)
	scan.Buffer(nil, line)
	for last := false; !last && scan.Scan(); {
		data, found := bytes.CutPrefix(scan.Bytes(), []byte("data:"))
		if data = bytes.TrimSpace(data); !found || len(data) == 0 {
			continue
		}
		if string(data) == "[DONE]" {
			a.finished = a.finished || from.marked
			break
		}
		whole := a.finished
		if last, err = from.event(data); err != nil {
			if whole {
				break // What comes after an answer doesn't spoil it.
			}
			return completion{}, err
		}
		if a.finished && !whole {
			finished()
		}
	}
	switch {
	case a.finished:
		return a.completion()
	case scan.Err() == bufio.ErrTooLong:
		return completion{}, errProvider
	case scan.Err() == nil && a.bare:
		return completion{}, errIncomplete
	}
	return completion{}, errCut
}

// An answerBody is an answer as it comes. Its end at the limit isn't that of the connection: whoever
// asks again then pays once more for an answer that is just as long.
type answerBody struct {
	r    io.Reader
	left int
	full bool // there was more
}

func (b *answerBody) Read(p []byte) (int, error) {
	if b.left == 0 {
		b.full = true
		return 0, io.EOF
	}
	n, err := b.r.Read(p[:min(len(p), b.left)])
	b.left -= n
	return n, err
}

// why is the reason for an error while it was read.
func (b *answerBody) why(err error) error {
	if err != nil && b.full {
		return errBudget
	}
	return err
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(b []byte) (int, error) { return f(b) }
