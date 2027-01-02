package ai

import "time"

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

// A listener hears the text of an answer as it comes, and when it ends with a call. Either
// can be nil.
type listener struct {
	text    func(string)
	calling func()
}

type readerFunc func([]byte) (int, error)

func (f readerFunc) Read(b []byte) (int, error) { return f(b) }
