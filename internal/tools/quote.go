package tools

import (
	"html"
	"regexp"
	"strings"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

var (
	// A link or a picture of Markdown. Only its text is on the page.
	markdownLink = regexp.MustCompile(`!?\[((?:[^\[\]]|\[[^\[\]]*\])*)\]\((?:<[^>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+"[^"]*")?\)`)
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
