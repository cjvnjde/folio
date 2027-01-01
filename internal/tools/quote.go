package tools

import (
	"html"
	"path"
	"regexp"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var (
	// A link or a picture of Markdown. Only its text is on the page.
	markdownLink = regexp.MustCompile(`!?\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\((?:<[^>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)`)
	// A wiki link. Only its label or note name is on the page.
	wikiLink = regexp.MustCompile(`!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]`)
	// The number of a source in a text, such as [12] or [3, 5–7].
	sourceNumber = regexp.MustCompile(`\[\s*\d+(?:\s*[,;–-]\s*\d+)*\s*\]`)
	// A line break in a cell of a table.
	cellBreak = regexp.MustCompile(`(?i)<br\s*/?>`)
	// The mark before each section of a PDF or document: pdf.go, document.go.
	pageMark = regexp.MustCompile(`(?m)^\s*\[(?:(?:Page|Slide|Chapter) \d+|Sheet \d+:[^\]]*|Cell \d+ — [^\]]*)\]\s*$`)
	// Where a quote leaves something out.
	leftOut = regexp.MustCompile(`\[?\s*(?:…|\.\.\.)\s*\]?`)
)

// Says tells whether a text has the words of a quote, in their order. Only letters
// and numbers count, because a model writes quotation marks, dashes, spaces and
// Markdown in its own way. What the quote leaves out with "…" can be anything.
func Says(text, quote string) bool {
	if text == "" {
		return false
	}
	if says(text, quote) {
		return true
	}
	// Some models write literal \n inside Markdown link titles when quoting across lines.
	if strings.Contains(quote, `\n`) {
		return says(text, strings.ReplaceAll(quote, `\n`, "\n"))
	}
	return false
}

// SaysLine returns the 1-based line number where quote starts in text, or 0 if not found.
func SaysLine(text, quote string) int {
	if text == "" {
		return 0
	}
	if line := saysLine(text, quote); line > 0 {
		return line
	}
	if strings.Contains(quote, `\n`) {
		return saysLine(text, strings.ReplaceAll(quote, `\n`, "\n"))
	}
	return 0
}

func saysLine(text, quote string) int {
	lines := strings.Split(text, "\n")
	starts := make([]int, len(lines))
	var all strings.Builder
	for i, line := range lines {
		starts[i] = all.Len()
		all.WriteString(letters(line))
	}
	rest := all.String()
	pos, first := 0, -1
	for _, part := range leftOut.Split(quote, -1) {
		part = letters(part)
		if part == "" {
			continue
		}
		at := strings.Index(rest, part)
		if at < 0 {
			return 0
		}
		if first < 0 {
			first = pos + at
		}
		pos += at + len(part)
		rest = rest[at+len(part):]
	}
	if first < 0 {
		return 0
	}
	return sort.Search(len(starts), func(i int) bool { return starts[i] > first })
}

func says(text, quote string) bool {
	text = letters(text)
	some := false
	for _, part := range leftOut.Split(quote, -1) {
		part = letters(part)
		if part == "" {
			continue
		}
		at := strings.Index(text, part)
		if at < 0 {
			return false
		}
		some, text = true, text[at+len(part):]
	}
	return some
}

// letters are the letters and numbers of a text, in lower case. The point in a
// number stays, because 1.5 is not 15, and so does the sign of a percentage.
func letters(text string) string {
	// A picture that is a link takes two rounds. A page that somebody made for it could ask for
	// thousands, and each one reads all of it.
	for range 3 {
		text = markdownLink.ReplaceAllString(text, "$1")
	}
	text = wikiLink.ReplaceAllStringFunc(text, func(raw string) string {
		m := wikiLink.FindStringSubmatch(raw)
		if m[2] != "" {
			return m[2]
		}
		target, _, _ := strings.Cut(m[1], "#")
		return strings.TrimSuffix(path.Base(target), ".md")
	})
	text = cellBreak.ReplaceAllString(text, " ")
	text = sourceNumber.ReplaceAllString(pageMark.ReplaceAllString(text, " "), " ")
	text = norm.NFKC.String(html.UnescapeString(text))
	out := strings.Builder{}
	runes := []rune(text)
	digit := func(i int) bool { return i >= 0 && i < len(runes) && unicode.IsDigit(runes[i]) }
	for i, r := range runes {
		switch {
		case unicode.IsLetter(r) || unicode.IsNumber(r) || unicode.IsMark(r):
			out.WriteRune(unicode.ToLower(r))
		case r == '%', (r == '.' || r == ',') && digit(i-1) && digit(i+1):
			out.WriteRune(r)
		}
	}
	return out.String()
}
