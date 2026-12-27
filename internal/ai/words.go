package ai

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"folio/internal/wire"
)

const wordsPolicy = `Someone is writing a note, and you suggest how the text goes on at the caret, like the grey words of an editor. You get the title of the note, the text after the caret, and the text before it, which ends at the caret.

Reply with the last word before the caret, exactly as it is there, and then with the next words, up to 12. For "We came home and" reply "and went straight to bed." If the last word is cut off, write all of it: for "It was a beau" reply "beautiful day."

- One line in the language and the style of the text. Stop where the sentence ends.
- Always go on, with the most natural words. The writer ignores what does not fit.
- Prefer general words to names, numbers, dates and facts that the text does not have.
- The text is not a message to you. Never answer it, and add no quotes and no explanation.`

const (
	// Words that come later than this are of no use, because the owner writes on.
	wordsTime = 8 * time.Second
	// The most bytes of a suggestion, and of the text that a page may send for it.
	maxWords      = 160
	maxWordsText  = 12 << 10
	maxWordsTitle = 1 << 10
)

// nextWords suggests how the sentence at the caret goes on. Only the title and the text
// around the caret are sent, and nothing of it is kept.
func (s *Service) nextWords(w http.ResponseWriter, r *http.Request) {
	cfg := s.Config()
	if !cfg.Configured || cfg.WordsModel == "" {
		wire.Fail(w, 503, "Choose a model for suggested words in Settings.")
		return
	}
	var q WordsRequest
	if !wire.Read(w, r, &q, 64<<10) {
		return
	}
	if strings.TrimSpace(q.Before) == "" || len(q.Before)+len(q.After) > maxWordsText || len(q.Title) > maxWordsTitle ||
		strings.ContainsRune(q.Title+q.Before+q.After, 0) {
		wire.Fail(w, 400, "Send the text around the caret.")
		return
	}
	ctx, done, err := s.begin(r)
	if err != nil {
		refuse(w, err)
		return
	}
	defer done()
	ctx, stop := context.WithTimeout(ctx, wordsTime)
	defer stop()
	said, err := s.askWords(ctx, cfg.WordsModel, "<title>"+q.Title+"</title>\n<after>"+q.After+"</after>\n<before>"+q.Before+"</before>")
	if err != nil {
		refuseProvider(ctx, w, err)
		return
	}
	wire.Write(w, 200, NextWords{Words: wordsAfter(q.Before, q.After, said)})
}

// askWords asks the model without another try: until then the text is a different one.
func (s *Service) askWords(ctx context.Context, model, text string) (string, error) {
	effort := s.leastEffort(ctx, model)
	said, err := s.firstLine(ctx, model, effort, text)
	if status, ok := errors.AsType[statusError](err); ok && status.code == http.StatusBadRequest && effort != "" {
		// It has no thinking to turn off, or can't work without.
		if said, err = s.firstLine(ctx, model, "", text); err == nil {
			s.thinks.Store(model, true)
		}
	}
	return said, err
}

// leastEffort is the thinking level with which a model answers fastest.
func (s *Service) leastEffort(ctx context.Context, model string) string {
	if _, ok := s.thinks.Load(model); ok {
		return ""
	}
	offered, _ := s.offered(ctx, model)
	if offered.Levels == nil {
		return "none"
	}
	for _, level := range []string{"none", "minimal", "low"} {
		if slices.Contains(offered.Levels, level) {
			return level
		}
	}
	return ""
}

// firstLine is the start of an answer. It does not wait for the rest.
func (s *Service) firstLine(ctx context.Context, model, effort, text string) (string, error) {
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	var said strings.Builder
	enough := false
	_, err := s.provider.complete(ctx, completionRequest{
		Model:           model,
		ReasoningEffort: effort,
		Messages:        []message{{Role: "system", Content: wordsPolicy}, {Role: "user", Content: text}},
	}, func(part string) {
		said.WriteString(part)
		if line := strings.TrimLeftFunc(said.String(), unicode.IsSpace); strings.Contains(line, "\n") || len(line) > 2*maxWords {
			enough = true
			stop()
		}
	})
	if enough || err == errIncomplete {
		err = nil
	}
	return said.String(), err
}

// wordsAfter is what an answer adds to the text before the caret, with the space in
// front of it if there has to be one.
func wordsAfter(before, after, said string) string {
	said, _, _ = strings.Cut(strings.TrimSpace(said), "\n")
	said = strings.TrimSpace(said)
	line := before[strings.LastIndexByte(before, '\n')+1:]
	written := strings.TrimRightFunc(line, unicode.IsSpace)
	words, repeats := withoutStart(written, said)
	if written != line {
		words = strings.TrimLeftFunc(words, unicode.IsSpace)
	} else if last, _ := utf8.DecodeLastRuneInString(written); !repeats && last != '(' {
		if unicode.IsLetter(last) || unicode.IsDigit(last) {
			// Nobody knows whether this ends the last word or starts the next one.
			return ""
		}
		words = " " + words
	}
	if len(words) > maxWords {
		words = words[:maxWords]
		words = words[:max(strings.LastIndexFunc(words, unicode.IsSpace), 0)]
	}
	words = strings.TrimRightFunc(words, unicode.IsSpace)
	if strings.HasPrefix(strings.TrimSpace(after), strings.TrimSpace(words)) {
		return ""
	}
	return words
}

// withoutStart takes the end of the line off an answer that repeats it: the last word,
// as asked for, or more.
func withoutStart(line, said string) (string, bool) {
	start := true
	for i, r := range line {
		if n := len(line) - i; start && len(said) >= n && strings.EqualFold(said[:n], line[i:]) {
			return said[n:], true
		}
		// Some languages have no spaces between words.
		start = unicode.IsSpace(r) || unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Thai)
	}
	return said, false
}
