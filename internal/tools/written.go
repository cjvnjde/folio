package tools

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/sergi/go-diff/diffmatchpatch"

	"folio/internal/links"
)

// A model copies a text from what it read, but not always letter by letter: it writes \n
// for every line break, ü as one letter, and often plain quotes and dashes for those of a
// printed text. What is here finds such a quote, and leaves the text as its writer wrote it.

func eolOf(text string) string {
	if strings.Contains(text, "\r\n") {
		return "\r\n"
	}
	return "\n"
}

// withBreaksOf gives words of a model the line breaks of a file: it writes \n in all of them.
func withBreaksOf(file, words string) string {
	return strings.ReplaceAll(strings.ReplaceAll(words, "\r\n", "\n"), "\n", eolOf(file))
}

// plainMark is the mark on a keyboard for one that looks like it. It is always one letter
// for one, so that places can be counted.
func plainMark(r rune) rune {
	switch r {
	case '‘', '’', '‚', '‛', 'ʼ', '′':
		return '\''
	case '“', '”', '„', '‟', '″':
		return '"'
	case '‐', '‑', '‒', '–', '—', '―', '−':
		return '-'
	}
	if unicode.Is(unicode.Zs, r) {
		return ' '
	}
	return r
}

// asWritten is a quote with its line breaks, the form of its accents, and its quotation
// marks, dashes and spaces as they are in the text, if only that differs. Places that look
// the same but are written differently are none.
func asWritten(text, quote string) string {
	if strings.Contains(text, quote) {
		return quote
	}
	quote = withBreaksOf(text, quote)
	form, want := links.Form(text), links.Form(quote)
	at := strings.Index(form, want)
	end, places := at+len(want), 0
	if at >= 0 {
		places = strings.Count(form, want)
	} else {
		plain, marks := strings.Map(plainMark, form), strings.Map(plainMark, want)
		if at = strings.Index(plain, marks); at < 0 {
			return quote
		}
		places = strings.Count(plain, marks)
		// The marks have other lengths in bytes, so the letters before are counted.
		at = afterLetters(form, utf8.RuneCountInString(plain[:at]))
		end = at + afterLetters(form[at:], utf8.RuneCountInString(marks))
	}
	from, to := links.Written(text, at, end)
	found := text[from:to]
	// The quote can end inside a letter with a mark that belongs to it.
	if links.Form(found) != form[at:end] || places != strings.Count(text, found) {
		return quote
	}
	return found
}

// afterLetters is where so many letters of a text end.
func afterLetters(text string, n int) int {
	for i := range text {
		if n == 0 {
			return i
		}
		n--
	}
	return len(text)
}

// inPlaceOf is what a model wants in the place of a text that it quoted with other marks.
// The words that it leaves as they are keep the marks that they have.
func inPlaceOf(found, quote, words string) string {
	there, quoted, wanted := []rune(found), []rune(quote), []rune(words)
	if found == quote || len(there) != len(quoted) {
		return words
	}
	from, to := 0, 0
	for _, part := range diffmatchpatch.New().DiffMainRunes(quoted, wanted, false) {
		n := utf8.RuneCountInString(part.Text)
		switch part.Type {
		case diffmatchpatch.DiffDelete:
			from += n
		case diffmatchpatch.DiffInsert:
			to += n
		case diffmatchpatch.DiffEqual:
			for range n {
				// A quotation mark that opened a word can close one now.
				if r := quoted[from]; r != '"' && r != '\'' || opens(quoted, from) == opens(wanted, to) {
					wanted[to] = there[from]
				}
				from, to = from+1, to+1
			}
		}
	}
	return string(wanted)
}

// opens tells whether a word begins after a mark.
func opens(text []rune, at int) bool {
	return at+1 < len(text) && (unicode.IsLetter(text[at+1]) || unicode.IsNumber(text[at+1]))
}
