package links

import (
	"bufio"
	"html"
	"io"
	"net/url"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/yuin/goldmark/v2/util"
	"golang.org/x/text/unicode/norm"
)

// Mentions is deliberately broader than the navigation index: deleting an
// ambiguous target is worse than retaining an extra file. Scan the source,
// including HTML, front matter, code, @mentions and unused link definitions.
// Index by the first word so each scan is independent of the vault size for
// text that doesn't contain a candidate filename.
type Mentions map[string][]mention

type mention struct{ name, id string }

func word(r rune) bool {
	return (unicode.IsLetter(r) || unicode.IsNumber(r)) && !unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana)
}

var assetID = regexp.MustCompile(`^[A-Za-z0-9_-]+`)

func token(s string) string {
	r, n := utf8.DecodeRuneInString(s)
	if !word(r) {
		return s[:n]
	}
	for i, r := range s[n:] {
		if !word(r) {
			return s[:n+i]
		}
	}
	return s
}

// fold makes names alike that differ only in case or in the form of their accents:
// a file from a Mac can have an "u" with a separate mark where a note has "ü".
func fold(s string) string { return norm.NFC.String(strings.ToLower(s)) }

func (m Mentions) Add(id, filename string) {
	name := fold(path.Base(filename))
	key := token(name)
	m[key] = append(m[key], mention{name, id})
}

var escapedPunctuation = regexp.MustCompile(`\\([[:punct:]])`)
var escapes = regexp.MustCompile(`(?:%[[:xdigit:]]{2})+`)

func (m Mentions) Scan(text string, keep func(string)) {
	m.scan(text, keep)
	// A stray percent elsewhere in the document must not defeat decoding.
	raw := text
	if strings.Contains(text, `\`) {
		text = escapedPunctuation.ReplaceAllString(text, "$1")
	}
	if strings.Contains(text, "&") {
		text = html.UnescapeString(text)
	}
	if strings.Contains(text, "%") {
		text = escapes.ReplaceAllStringFunc(text, func(s string) string {
			decoded, _ := url.PathUnescape(s)
			return decoded
		})
	}
	if text != raw {
		m.scan(text, keep)
	}
}

// ScanReader uses overlapping windows for large markup files. Half a window
// spans even an entity-escaped 255-byte filename crossing a buffer boundary.
func (m Mentions) ScanReader(src io.Reader, keep func(string)) error {
	r := bufio.NewReaderSize(src, 32<<10)
	for {
		buf, err := r.Peek(r.Size())
		m.Scan(util.BytesToReadOnlyString(buf), keep)
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if _, err := r.Discard(r.Size() / 2); err != nil {
			return err
		}
	}
}

func (m Mentions) scan(text string, keep func(string)) {
	for rest := text; ; {
		_, after, ok := strings.Cut(rest, "/api/assets/")
		if !ok {
			break
		}
		// A copy: the text can be a reader's memory, which the next part overwrites.
		keep(strings.Clone(assetID.FindString(after)))
		rest = after
	}
	for rest := fold(text); len(rest) > 0; {
		key := token(rest)
		for _, candidate := range m[key] {
			if strings.HasPrefix(rest, candidate.name) {
				next, _ := utf8.DecodeRuneInString(rest[len(candidate.name):])
				if !word(next) {
					keep(candidate.id)
				}
			}
		}
		rest = rest[len(key):]
	}
}
