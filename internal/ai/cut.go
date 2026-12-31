package ai

import (
	"cmp"
	"encoding/json/v2"
	"strings"
	"unicode"
	"unicode/utf8"
)

// A model can write only so much at once. What it wrote until then is good, so it goes on
// from there, and Folio puts the parts together.

const (
	// A model that goes on for longer than this doesn't come to an end by itself.
	mostParts = 10
	// Two lines that are the same for so many bytes are the same line.
	sameLine = 12
)

// How a model learns that it was cut off. It must not take that for a wish of the owner.
var afterCut = map[cut]string{
	cutText:    "Your answer reached the most that you can write at once. Go on with the next word, as if there had been no break. Repeat nothing and say nothing about this: the owner sees both parts as one answer.",
	cutCall:    "You reached the most that you can write at once, in the middle of a call. So none of the calls of that step was made. Make them again with less text in each: write a long note in several steps, for example.",
	cutThought: "You reached the most that you can write at once while you still thought, so nothing of your answer came. Think less this time.",
}

// pieces are the parts of one answer.
type pieces struct {
	text  string
	tail  string // trimmed openWord from the last cut piece, restored if continuation cannot fit
	count int    // in a row, also of answers that had no text
	gone  bool   // from the browser, which shows what happens in its place
}

// next is what a part adds to the ones before. They end with a space or a new line, so the
// part needs none. In a code block, a model likes to open the block again.
func (p *pieces) next(part string) string {
	if last, _ := utf8.DecodeLastRuneInString(p.text); !unicode.IsSpace(last) {
		return part
	}
	part = strings.TrimLeftFunc(part, unicode.IsSpace)
	if line, rest, _ := strings.Cut(part, "\n"); strings.HasPrefix(line, fence) && strings.Trim(line, "` ") != "" && p.inCode() {
		return strings.TrimLeftFunc(rest, unicode.IsSpace)
	}
	return part
}

const fence = "```"

// inCode tells whether the text ends in a code block.
func (p *pieces) inCode() (is bool) {
	for line := range strings.Lines(p.text) {
		if strings.HasPrefix(strings.TrimSpace(line), fence) {
			is = !is
		}
	}
	return is
}

// begun tells whether enough of a part is there for next.
func (p *pieces) begun(part string) bool {
	part = strings.TrimLeftFunc(part, unicode.IsSpace)
	return part != "" && (p.text == "" || strings.Contains(part, "\n") || !strings.HasPrefix(part, fence[:min(len(part), len(fence))]))
}

// add puts the next part to the ones before. In a table or a list, a model can begin the
// open line again. Then the new one takes its place. Until the answer is whole, the browser
// shows both.
func (p *pieces) add(part string) {
	part = p.next(part)
	line := strings.TrimSpace(p.text[strings.LastIndexByte(p.text, '\n')+1:])
	same := 0
	for same < min(len(line), len(part)) && line[same] == part[same] {
		same++
	}
	rest := part[same:]
	after, _ := utf8.DecodeRuneInString(rest)
	whole := same == len(line) && !unicode.IsLetter(after) && !unicode.IsDigit(after) && strings.TrimSpace(rest) != ""
	if line != "" && (whole || same >= sameLine) {
		p.text = p.text[:strings.LastIndex(p.text, line)]
	}
	p.text += part
}

// all is the answer with its last part.
func (p *pieces) all(last string) string {
	p.add(last)
	whole := p.text
	*p = pieces{}
	return whole
}

// finishEarly returns the text gathered so far (including any trimmed trailing word)
// when a continuation cannot fit in the model's context window.
func (p *pieces) finishEarly() string {
	whole := p.text + p.tail
	*p = pieces{}
	return whole
}

// openWord is how many bytes the last word of a text has, with the space after it. A model
// that is cut off can't tell whether that word was whole, nor what came after it. So Folio
// takes it back, and the model goes on with it. It is 0 when there is nothing before the
// word, and in a text without spaces, such as a long address or Japanese.
func openWord(text string) int {
	const longest = 160 // bytes
	text = text[max(0, len(text)-2*longest):]
	word := strings.TrimRightFunc(text, unicode.IsSpace)
	at := strings.LastIndexFunc(word, unicode.IsSpace)
	if at < 0 || len(word)-at > longest {
		return 0
	}
	_, space := utf8.DecodeRuneInString(word[at:])
	return len(text) - at - space
}

// goesOnAfter takes an answer that was cut off. The model gets it with the request to go
// on. It is false when the answer has to do as it is.
func (w *work) goesOnAfter(answer completion) (bool, error) {
	so := &w.so
	so.count++
	switch {
	case answer.Cut == cutText && so.count >= mostParts:
		return false, nil
	case answer.Cut != cutText && so.count >= brokenTries:
		return false, errIncomplete
	}
	text, err := json.Marshal(input{Instruction: "This comes from Folio and not from the owner. " + afterCut[answer.Cut]})
	if err != nil {
		return false, errProvider
	}
	if answer.Cut == cutText {
		cutAt := len(answer.Content) - openWord(answer.Content)
		so.tail = answer.Content[cutAt:]
		answer.Content = answer.Content[:cutAt]
		so.add(answer.Content)
	} else if answer.Content != "" {
		// The browser shows this in place of the text, which is no part of the answer.
		w.report("Trying again with less text at once…")
		so.gone = true
	}
	w.writtenBytes += len(answer.Content)
	w.toolHistory = append(w.toolHistory,
		message{Role: "assistant", Content: cmp.Or(strings.TrimRight(answer.Content, " \n"), "(Cut off.)"), piece: true},
		message{Role: "user", Content: string(text), piece: true})
	return true, nil
}
