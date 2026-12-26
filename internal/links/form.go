package links

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

// Form is the same for two texts that look the same. A name or a text from a Mac can
// have a "u" with a separate mark where another one has the letter "ü".
func Form(text string) string { return norm.NFC.String(text) }

// Fold is the same for two names that differ only in capital letters or in their Form.
// Some letters have their accent in one with it only as a small letter, so it needs the
// Form of both.
func Fold(text string) string { return Form(strings.ToLower(Form(text))) }

// Written finds a part of the Form of a text in the text itself. Both are in bytes. A
// letter stays whole, with all of its marks. The browser finds the same place, see
// written in web/src/sync/wordSearch.ts.
func Written(text string, from, to int) (int, int) {
	start, _ := letterAt(text, from)
	_, end := letterAt(text, to)
	return start, end
}

// letterAt is the letter around a place in the Form of a text. It is empty if the place
// is between two letters.
func letterAt(text string, place int) (from, to int) {
	for _, step := range []int{1024, 32, 1} { // In a long text, one letter after the other is slow.
		for from < len(text) {
			next := letterEnd(text, from+step)
			size := len(Form(text[from:next]))
			if size > place {
				break
			}
			from, place = next, place-size
		}
	}
	if place == 0 {
		return from, from
	}
	return from, letterEnd(text, from+1)
}

// letterEnd is the first place from at on where a letter ends together with its marks.
func letterEnd(text string, at int) int {
	for ; at < len(text); at++ {
		if !utf8.RuneStart(text[at]) {
			continue
		}
		// The vowel and the end of a Korean syllable join it as marks do.
		if r, _ := utf8.DecodeRuneInString(text[at:]); !unicode.IsMark(r) && (r < 0x1160 || r > 0x11FF) {
			return at
		}
	}
	return len(text)
}
