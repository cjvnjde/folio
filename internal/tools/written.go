package tools

import (
	"cmp"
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

// lineEOLAt returns the line ending used by the line at byte offset pos, falling back
// to the previous line's ending or eolOf(text).
func lineEOLAt(text string, pos int) string {
	pos = min(max(0, pos), len(text))
	if nl := strings.IndexByte(text[pos:], '\n'); nl >= 0 {
		if pos+nl > 0 && text[pos+nl-1] == '\r' {
			return "\r\n"
		}
		return "\n"
	}
	if nl := strings.LastIndexByte(text[:pos], '\n'); nl >= 0 {
		if nl > 0 && text[nl-1] == '\r' {
			return "\r\n"
		}
		return "\n"
	}
	return eolOf(text)
}

func lf(s string) string {
	return strings.ReplaceAll(s, "\r\n", "\n")
}

func trimOneTrailingEOL(s string) string {
	if strings.HasSuffix(s, "\r\n") {
		return s[:len(s)-2]
	}
	return strings.TrimSuffix(s, "\n")
}

// withBreaksOf gives words of a model the line breaks of a file: it writes \n in all of them.
func withBreaksOf(file, words string) string {
	return strings.ReplaceAll(lf(words), "\n", eolOf(file))
}

func withEOL(words, eol string) string {
	return strings.ReplaceAll(lf(words), "\n", eol)
}

type rawLine struct {
	body string
	eol  string
}

func splitRawLines(text string) []rawLine {
	if text == "" {
		return nil
	}
	var out []rawLine
	for raw := range strings.Lines(text) {
		switch {
		case strings.HasSuffix(raw, "\r\n"):
			out = append(out, rawLine{body: raw[:len(raw)-2], eol: "\r\n"})
		case strings.HasSuffix(raw, "\n"):
			out = append(out, rawLine{body: raw[:len(raw)-1], eol: "\n"})
		default:
			out = append(out, rawLine{body: raw})
		}
	}
	return out
}

// preserveLineEndings restores the original per-line endings from before onto after,
// so edits in CRLF or mixed-EOL files never alter line endings on untouched lines.
func preserveLineEndings(before, after, fallbackEOL string) string {
	if after == "" {
		return ""
	}
	if fallbackEOL == "" {
		fallbackEOL = "\n"
	}
	bLines := splitRawLines(before)
	if len(bLines) == 0 {
		return withEOL(after, fallbackEOL)
	}
	aLines := splitRawLines(after)
	if len(aLines) == 0 {
		return ""
	}
	// DiffLinesToRunes supports up to ~1.1M unique lines; fall back safely if ever exceeded.
	if len(bLines)+len(aLines) > 1_000_000 {
		return withEOL(after, fallbackEOL)
	}
	var bBuf, aBuf strings.Builder
	for _, l := range bLines {
		bBuf.WriteString(l.body)
		bBuf.WriteByte('\n')
	}
	for _, l := range aLines {
		aBuf.WriteString(l.body)
		aBuf.WriteByte('\n')
	}
	dmp := diffmatchpatch.New()
	r1, r2, _ := dmp.DiffLinesToRunes(bBuf.String(), aBuf.String())
	diffs := dmp.DiffMainRunes(r1, r2, false)

	var out strings.Builder
	out.Grow(len(after) + len(aLines))
	bi, ai := 0, 0
	for i := 0; i < len(diffs); i++ {
		d := diffs[i]
		n := utf8.RuneCountInString(d.Text)
		switch d.Type {
		case diffmatchpatch.DiffEqual:
			for k := range n {
				out.WriteString(aLines[ai+k].body)
				if aLines[ai+k].eol != "" {
					out.WriteString(cmp.Or(bLines[bi+k].eol, fallbackEOL))
				}
			}
			bi += n
			ai += n
		case diffmatchpatch.DiffDelete:
			ins := 0
			if i+1 < len(diffs) && diffs[i+1].Type == diffmatchpatch.DiffInsert {
				ins = utf8.RuneCountInString(diffs[i+1].Text)
				i++
			}
			for k := range ins {
				out.WriteString(aLines[ai+k].body)
				if aLines[ai+k].eol != "" {
					var eol string
					if k < n && bLines[bi+k].eol != "" {
						eol = bLines[bi+k].eol
					} else if n > 0 && bLines[bi+n-1].eol != "" {
						eol = bLines[bi+n-1].eol
					} else if bi > 0 && bLines[bi-1].eol != "" {
						eol = bLines[bi-1].eol
					} else {
						eol = fallbackEOL
					}
					out.WriteString(eol)
				}
			}
			bi += n
			ai += ins
		case diffmatchpatch.DiffInsert:
			local := fallbackEOL
			if bi < len(bLines) && bLines[bi].eol != "" {
				local = bLines[bi].eol
			} else if bi > 0 && bLines[bi-1].eol != "" {
				local = bLines[bi-1].eol
			}
			for k := range n {
				out.WriteString(aLines[ai+k].body)
				if aLines[ai+k].eol != "" {
					out.WriteString(local)
				}
			}
			ai += n
		}
	}
	return out.String()
}

// replaceInPlace applies smart-mark preservation (inPlaceOf) and per-line EOL
// preservation to a replacement for docText[at.From:at.To].
func replaceInPlace(docText string, at Span, expected, rep string) string {
	found := docText[at.From:at.To]
	words := inPlaceOf(lf(found), lf(expected), lf(rep))
	return preserveLineEndings(found, words, lineEOLAt(docText, at.From))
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
	if crlf := withBreaksOf(text, quote); crlf != quote && strings.Contains(text, crlf) {
		return crlf
	}
	// Normalize \r\n to \n while tracking exact byte offsets back to text so mixed-EOL
	// quotes also locate their exact bytes in text.
	normText := text
	var toOrig []int
	if strings.Contains(text, "\r\n") && strings.Contains(quote, "\n") {
		var b strings.Builder
		b.Grow(len(text))
		toOrig = make([]int, 0, len(text)+1)
		for i := 0; i < len(text); i++ {
			if text[i] == '\r' && i+1 < len(text) && text[i+1] == '\n' {
				continue
			}
			toOrig = append(toOrig, i)
			b.WriteByte(text[i])
		}
		toOrig = append(toOrig, len(text))
		normText = b.String()
	}
	normQuote := quote
	if toOrig != nil {
		normQuote = lf(quote)
	} else {
		normQuote = withBreaksOf(text, quote)
	}
	form, want := links.Form(normText), links.Form(normQuote)
	at := strings.Index(form, want)
	end, places := at+len(want), 0
	if at >= 0 {
		places = strings.Count(form, want)
	} else {
		plain, marks := strings.Map(plainMark, form), strings.Map(plainMark, want)
		if at = strings.Index(plain, marks); at < 0 {
			return normQuote
		}
		places = strings.Count(plain, marks)
		// The marks have other lengths in bytes, so the letters before are counted.
		at = afterLetters(form, utf8.RuneCountInString(plain[:at]))
		end = at + afterLetters(form[at:], utf8.RuneCountInString(marks))
	}
	from, to := links.Written(normText, at, end)
	if toOrig != nil {
		oFrom, oTo := toOrig[from], toOrig[to]
		// If the match ended right after a \n whose \r preceded it inside the match,
		// oTo is already past \n; if it ended right before \r\n, back up before \r.
		if to < len(normText) && oTo > oFrom && text[oTo-1] == '\r' {
			oTo--
		}
		from, to = oFrom, oTo
	}
	found := text[from:to]
	// The quote can end inside a letter with a mark that belongs to it.
	if links.Form(lf(found)) != form[at:end] || places != strings.Count(text, found) {
		return normQuote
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
