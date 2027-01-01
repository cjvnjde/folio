package tools

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/vault"
)

// Unambiguous 32-character lowercase alphabet (10 bits per 2-char hash -> 1,024 buckets).
const anchorAlphabet = "0123456789abcdefghjkmnpqrstvwxyz"

// docLine holds byte boundaries and the 2-char hash of one 1-based line.
type docLine struct {
	start   int // first byte of the line
	bodyEnd int // byte before \r\n or \n (or EOF)
	end     int // byte after \r\n or \n (or EOF)
	hash    string
}

const hashStart uint32 = 2166136261

// hashOn goes on with the hash of a text (FNV-1a).
func hashOn(h uint32, text string) uint32 {
	for i := 0; i < len(text); i++ {
		h ^= uint32(text[i])
		h *= 16777619
	}
	return h
}

// shortHash returns a hash as 2 characters.
func shortHash(h uint32) string {
	v := (h ^ (h >> 10) ^ (h >> 20)) & 0x3ff
	return string([]byte{anchorAlphabet[v>>5], anchorAlphabet[v&31]})
}

// splitDocLines indexes all lines of text with their byte spans and hashes.
// For line 1, a leading UTF-8 BOM is excluded from the hash so asset edits match.
//
// Blank lines, "}" or "---" are there many times. After an edit, another one can have the
// number that a model remembers. So the hash of a line that is not the only one of its kind
// has all lines from the closest one above that is, to the closest one below.
func splitDocLines(text string) []docLine {
	if text == "" {
		return nil
	}
	var out []docLine
	var bodies []string
	times := map[string]int{}
	at := 0
	for raw := range strings.Lines(text) {
		body := strings.TrimRight(raw, "\r\n")
		out = append(out, docLine{start: at, bodyEnd: at + len(body), end: at + len(raw)})
		if at == 0 {
			body = strings.TrimPrefix(body, "\ufeff")
		}
		bodies = append(bodies, body)
		times[body]++
		at += len(raw)
	}
	// on adds a line to the hash of its neighbors, or starts again with one that is there once.
	on := func(h uint32, body string) uint32 {
		if times[body] == 1 {
			h = hashStart
		}
		return hashOn(hashOn(h, body), "\n")
	}
	above := make([]uint32, len(out)) // with the line itself
	h := hashStart
	for i, body := range bodies {
		h = on(h, body)
		above[i] = h
	}
	h = hashStart
	for i, body := range slices.Backward(bodies) {
		if times[body] > 1 {
			above[i] = hashOn(above[i], strconv.Itoa(int(h)))
		}
		out[i].hash = shortHash(above[i])
		h = on(h, body)
	}
	return out
}

// FormatAnchored prefixes every line of text[from:to] with "<line>#<hash>|". The part has
// to start with a line. Line endings and trailing-newline presence are preserved verbatim
// so StripAnchored round-trips losslessly.
func FormatAnchored(text string, from, to int) string {
	before := strings.Count(text[:from], "\n")
	return tagLines(text[from:to], splitDocLines(text)[before:], before+1)
}

// tagLines prefixes the lines of a part, which have these hashes and are numbered from startLine.
func tagLines(part string, lines []docLine, startLine int) string {
	var b strings.Builder
	b.Grow(len(part) + 8*(1+strings.Count(part, "\n")))
	i := 0
	for raw := range strings.Lines(part) {
		b.WriteString(strconv.Itoa(startLine + i))
		b.WriteByte('#')
		b.WriteString(lines[i].hash)
		b.WriteByte('|')
		b.WriteString(raw)
		i++
	}
	return b.String()
}

// StripAnchored removes exactly one leading "<line>#<hash>|" prefix from every
// line of formatted. It returns ok=true when formatted is empty or every line
// had a valid anchor prefix.
func StripAnchored(formatted string) (string, bool) {
	if formatted == "" {
		return "", true
	}
	var b strings.Builder
	b.Grow(len(formatted))
	for raw := range strings.Lines(formatted) {
		rest, _, _, ok := cutAnchorPrefix(raw)
		if !ok {
			return formatted, false
		}
		b.WriteString(rest)
	}
	return b.String(), true
}

// cutAnchorPrefix parses a leading "<digits>#<2hash>|" prefix on a line using
// the exact lowercase anchorAlphabet emitted by FormatAnchored.
func cutAnchorPrefix(line string) (rest string, lineNum int, hash string, ok bool) {
	bar := strings.IndexByte(line, '|')
	if bar < 4 || bar > 16 {
		return line, 0, "", false
	}
	n, h, valid := parseAnchorToken(line[:bar], true)
	if !valid {
		return line, 0, "", false
	}
	return line[bar+1:], n, h, true
}

// parseAnchorToken parses "<digits>#<2chars>" using anchorAlphabet.
// When strictCase is true, hash characters must already be lowercase.
func parseAnchorToken(s string, strictCase bool) (line int, hash string, ok bool) {
	numPart, hashPart, found := strings.Cut(s, "#")
	if !found || len(numPart) == 0 || len(hashPart) != 2 {
		return 0, "", false
	}
	n, err := strconv.Atoi(numPart)
	if err != nil || n < 1 {
		return 0, "", false
	}
	if !strictCase {
		hashPart = strings.ToLower(hashPart)
	}
	for i := 0; i < 2; i++ {
		if strings.IndexByte(anchorAlphabet, hashPart[i]) < 0 {
			return 0, "", false
		}
	}
	return n, hashPart, true
}

// parseAnchor parses an anchor argument such as "42#a7" (tolerating a trailing
// "|" or copied line suffix like "42#a7|foo").
func parseAnchor(raw string) (line int, hash string, ok bool) {
	s := strings.TrimSpace(raw)
	if before, _, hasBar := strings.Cut(s, "|"); hasBar {
		s = strings.TrimSpace(before)
	}
	return parseAnchorToken(s, false)
}

// stripLeakedAnchors removes accidentally echoed "<line>#<hash>|" prefixes from
// replacement or quote text without disturbing legitimate text that looks like an anchor.
func stripLeakedAnchors(docText string, lines []docLine, text string, targetLines ...int) (string, bool) {
	if text == "" || !strings.Contains(text, "#") || !strings.Contains(text, "|") {
		return text, false
	}
	type parsedLine struct {
		raw       string
		rest      string
		lineNum   int
		hash      string
		hasPref   bool
		isEmpty   bool
		realMatch bool
	}
	var parsed []parsedLine
	nonEmpty, prefixed, realMatches := 0, 0, 0
	for raw := range strings.Lines(text) {
		body := strings.TrimRight(raw, "\r\n")
		pl := parsedLine{raw: raw, isEmpty: strings.TrimSpace(body) == ""}
		if !pl.isEmpty {
			nonEmpty++
		}
		if rest, n, h, ok := cutAnchorPrefix(raw); ok {
			pl.rest, pl.lineNum, pl.hash, pl.hasPref = rest, n, h, true
			if !pl.isEmpty {
				prefixed++
			}
			if n >= 1 && n <= len(lines) && (len(targetLines) == 0 || slices.Contains(targetLines, n)) {
				orig := docText[lines[n-1].start:lines[n-1].bodyEnd]
				if n == 1 {
					orig = strings.TrimPrefix(orig, "\ufeff")
				}
				prefix := raw[:len(raw)-len(rest)]
				// Chats from before 2027 have hashes of the line alone. They lead nowhere any
				// more, but must not get into a note either.
				if (lines[n-1].hash == h || shortHash(hashOn(hashStart, orig)) == h) && !strings.HasPrefix(orig, prefix) {
					pl.realMatch = true
					realMatches++
				}
			}
		}
		parsed = append(parsed, pl)
	}
	if prefixed == 0 || realMatches == 0 {
		return text, false
	}
	// Strip all prefixes only when every non-empty line is prefixed and at least
	// one genuinely matches a real document anchor. For partially prefixed text
	// (e.g., whole-note rewrites with newly added unprefixed lines), require at
	// least two real matches and strip only the matched lines.
	stripAll := nonEmpty > 0 && prefixed == nonEmpty
	if !stripAll && realMatches < 2 {
		return text, false
	}
	var b strings.Builder
	b.Grow(len(text))
	changed := false
	for _, pl := range parsed {
		if pl.hasPref && (stripAll || pl.realMatch) {
			b.WriteString(pl.rest)
			changed = true
		} else {
			b.WriteString(pl.raw)
		}
	}
	return b.String(), changed
}

// newLines are the lines that a model gives for a place, without anchors that it repeated and without
// the line break at their end, which it may write or not.
func newLines(docText string, lines []docLine, text string, targetLines ...int) string {
	stripped, _ := stripLeakedAnchors(docText, lines, text, targetLines...)
	if trimOneTrailingEOL(text) == text {
		// A break at the end comes from a blank line, of which only the anchor was there.
		return stripped
	}
	return trimOneTrailingEOL(stripped)
}

// resolveAnchorRange resolves a start (and optional inclusive end) line-hash edit
// into an exact byte Edit, strictly enforcing selection scope and EOL preservation.
func (c *Call) resolveAnchorRange(doc vault.Document, lines []docLine, startRaw, endRaw, replacement string) (Edit, error) {
	sLine, sHash, ok := parseAnchor(startRaw)
	if !ok {
		return Edit{}, problem("invalid_arguments", fmt.Sprintf("Invalid start anchor %q. Use line#hash from read with lines: true, such as 42#a7.", startRaw))
	}
	eLine, eHash := sLine, sHash
	if endRaw != "" {
		eLine, eHash, ok = parseAnchor(endRaw)
		if !ok {
			return Edit{}, problem("invalid_arguments", fmt.Sprintf("Invalid end anchor %q. Use line#hash from read with lines: true, such as 68#f2.", endRaw))
		}
		if eLine < sLine {
			return Edit{}, problem("invalid_arguments", "end line must be at or after start line.")
		}
	}
	spans := c.Changes.Editable(doc.ID)
	if err := verifyAnchor(doc.Text, lines, spans, startRaw, sLine, sHash, eLine-sLine); err != nil {
		return Edit{}, err
	}
	if endRaw != "" {
		if err := verifyAnchor(doc.Text, lines, spans, endRaw, eLine, eHash, 0); err != nil {
			return Edit{}, err
		}
	}
	if c.Limits.Read > 0 {
		for n := sLine; n <= eLine; n++ {
			if lines[n-1].end-lines[n-1].start > c.Limits.Read {
				return Edit{}, problem("line_too_long", fmt.Sprintf("Line %d is longer than one read, so replacing it by line anchor could lose unread text. Read it with from/to (without lines: true) and edit it with expectedText.", n))
			}
		}
	}

	// Build target line list for leak detection.
	var targets []int
	for n := sLine; n <= min(eLine, sLine+128); n++ {
		targets = append(targets, n)
	}
	rep := newLines(doc.Text, lines, replacement, targets...)
	if doc.Kind == vault.KindAsset {
		rep = strings.TrimPrefix(rep, "\ufeff")
	}

	from := lines[sLine-1].start
	if doc.Kind == vault.KindAsset && sLine == 1 && strings.HasPrefix(doc.Text, "\ufeff") {
		from = len("\ufeff")
	}
	if replacement == "" {
		// Deletion removes the full line(s) including their line endings.
		span := Span{From: from, To: lines[eLine-1].end}
		if spans != nil && !within(spans, span) {
			// If selection excludes the trailing line break of the final line,
			// fall back to bodyEnd when that stays inside the selection.
			bodySpan := Span{From: from, To: lines[eLine-1].bodyEnd}
			if within(spans, bodySpan) {
				span = bodySpan
			} else {
				return Edit{}, errOutside
			}
		}
		return Edit{Span: span, Text: ""}, nil
	}

	span := Span{From: from, To: lines[eLine-1].bodyEnd}
	if spans != nil && !within(spans, span) {
		return Edit{}, errOutside
	}
	rep = preserveLineEndings(doc.Text[span.From:span.To], rep, lineEOLAt(doc.Text, span.From))
	return Edit{Span: span, Text: rep}, nil
}

// resolveAnchoredExpected handles edits that supply both start(/end) anchors and
// expectedText: it verifies the line anchors and locates expectedText strictly
// inside that verified line range (also enforcing the caller's Editable scope).
func (c *Call) resolveAnchoredExpected(doc vault.Document, lines []docLine, startRaw, endRaw, expected string, from *int, replacement string) (Edit, error) {
	sLine, sHash, ok := parseAnchor(startRaw)
	if !ok {
		return Edit{}, problem("invalid_arguments", fmt.Sprintf("Invalid start anchor %q. Use line#hash such as 42#a7.", startRaw))
	}
	eLine, eHash := sLine, sHash
	if endRaw != "" {
		eLine, eHash, ok = parseAnchor(endRaw)
		if !ok {
			return Edit{}, problem("invalid_arguments", fmt.Sprintf("Invalid end anchor %q. Use line#hash such as 68#f2.", endRaw))
		}
		if eLine < sLine {
			return Edit{}, problem("invalid_arguments", "end line must be at or after start line.")
		}
	}
	spans := c.Changes.Editable(doc.ID)
	if err := verifyAnchor(doc.Text, lines, spans, startRaw, sLine, sHash, eLine-sLine); err != nil {
		return Edit{}, err
	}
	if endRaw != "" {
		if err := verifyAnchor(doc.Text, lines, spans, endRaw, eLine, eHash, 0); err != nil {
			return Edit{}, err
		}
	}
	rangeSpan := Span{From: lines[sLine-1].start, To: lines[eLine-1].end}
	if doc.Kind == vault.KindAsset && sLine == 1 && strings.HasPrefix(doc.Text, "\ufeff") {
		rangeSpan.From = len("\ufeff")
	}
	// Intersect the verified line range with the caller's editable selection spans.
	var allowed []Span
	if spans == nil {
		allowed = []Span{rangeSpan}
	} else {
		for _, s := range spans {
			lo, hi := max(s.From, rangeSpan.From), min(s.To, rangeSpan.To)
			if lo < hi {
				allowed = append(allowed, Span{lo, hi})
			}
		}
		if len(allowed) == 0 {
			return Edit{}, errOutside
		}
	}

	var targets []int
	for n := sLine; n <= min(eLine, sLine+128); n++ {
		targets = append(targets, n)
	}
	if doc.Kind == vault.KindAsset {
		expected, replacement = strings.TrimPrefix(expected, "\ufeff"), strings.TrimPrefix(replacement, "\ufeff")
	}
	if !strings.Contains(doc.Text[rangeSpan.From:rangeSpan.To], expected) {
		if stripped, changed := stripLeakedAnchors(doc.Text, lines, expected, targets...); changed && stripped != "" {
			expected = stripped
		}
	}
	replacement, _ = stripLeakedAnchors(doc.Text, lines, replacement, targets...)

	// Trim trailing single newline from expected/replacement if the model matched the
	// body of lines[sLine..eLine] with a trailing newline while the last line lacks one.
	scoped := *c
	scoped.Changes = narrowEditable{Changes: c.Changes, spans: allowed}
	at, err := scoped.Locate(doc, Quote{expected, from})
	if err != nil {
		// If expected had a trailing newline that exceeded the end of the file, retry without it.
		if trimmed := trimOneTrailingEOL(expected); trimmed != "" && trimmed != expected {
			if at2, err2 := scoped.Locate(doc, Quote{trimmed, from}); err2 == nil {
				rep := trimOneTrailingEOL(replacement)
				return Edit{at2, replaceInPlace(doc.Text, at2, trimmed, rep)}, nil
			}
		}
		return Edit{}, err
	}
	return Edit{at, replaceInPlace(doc.Text, at, expected, replacement)}, nil
}

type narrowEditable struct {
	Changes
	spans []Span
}

func (n narrowEditable) Editable(string) []Span { return n.spans }

// resolveAnchorAfter resolves an insertion after a line anchor (or "0" for the top of the file).
func (c *Call) resolveAnchorAfter(doc vault.Document, lines []docLine, afterRaw, replacement string) (Edit, error) {
	if replacement == "" {
		return Edit{}, problem("invalid_arguments", "replacement can't be empty with after.")
	}
	spans := c.Changes.Editable(doc.ID)
	trimmed := strings.TrimSpace(afterRaw)
	if trimmed == "0" || strings.EqualFold(trimmed, "top") {
		at := 0
		fmNoBreak := false
		eol := lineEOLAt(doc.Text, 0)
		if doc.Kind == vault.KindNote {
			if fm := links.Frontmatter(doc.Text); fm > 0 {
				switch {
				case strings.HasPrefix(doc.Text[fm:], "\r\n"):
					at, eol = fm+2, "\r\n"
				case strings.HasPrefix(doc.Text[fm:], "\n"):
					at, eol = fm+1, "\n"
				default:
					at, fmNoBreak = fm, true
				}
			}
		} else if doc.Kind == vault.KindAsset && strings.HasPrefix(doc.Text, "\ufeff") {
			at = len("\ufeff")
		}
		targetLine := 1 + strings.Count(doc.Text[:at], "\n")
		rep := newLines(doc.Text, lines, replacement, targetLine)
		if doc.Kind == vault.KindAsset {
			rep = strings.TrimPrefix(rep, "\ufeff")
		}
		rep = withEOL(rep, eol)
		if spans != nil && !within(spans, Span{at, at}) {
			return Edit{}, errOutside
		}
		if fmNoBreak {
			return Edit{Span: Span{at, at}, Text: eol + rep}, nil
		}
		if doc.Text == "" || (doc.Kind == vault.KindAsset && doc.Text == "\ufeff") {
			return Edit{Span: Span{at, at}, Text: rep}, nil
		}
		return Edit{Span: Span{at, at}, Text: rep + eol}, nil
	}

	aLine, aHash, ok := parseAnchor(afterRaw)
	if !ok {
		return Edit{}, problem("invalid_arguments", fmt.Sprintf("Invalid after anchor %q. Use line#hash (such as 42#a7) or 0 for the top.", afterRaw))
	}
	if err := verifyAnchor(doc.Text, lines, spans, afterRaw, aLine, aHash, 0); err != nil {
		return Edit{}, err
	}
	ln := lines[aLine-1]
	eol := lineEOLAt(doc.Text, ln.start)
	if ln.end > ln.bodyEnd {
		eol = doc.Text[ln.bodyEnd:ln.end]
	}
	rep := newLines(doc.Text, lines, replacement, aLine)
	if doc.Kind == vault.KindAsset {
		rep = strings.TrimPrefix(rep, "\ufeff")
	}
	rep = withEOL(rep, eol)

	// Line must be inside editable scope.
	if spans != nil && !within(spans, Span{ln.start, ln.bodyEnd}) && !within(spans, Span{ln.end, ln.end}) {
		return Edit{}, errOutside
	}
	if ln.end > ln.bodyEnd {
		// Line already ends with a line break.
		if spans == nil || within(spans, Span{ln.end, ln.end}) {
			return Edit{Span: Span{ln.end, ln.end}, Text: rep + eol}, nil
		}
		// Selection ends right before the line break (at bodyEnd).
		if within(spans, Span{ln.bodyEnd, ln.bodyEnd}) {
			return Edit{Span: Span{ln.bodyEnd, ln.bodyEnd}, Text: eol + rep}, nil
		}
		return Edit{}, errOutside
	}
	// Last line without a trailing line break.
	if spans != nil && !within(spans, Span{ln.end, ln.end}) {
		return Edit{}, errOutside
	}
	return Edit{Span: Span{ln.end, ln.end}, Text: eol + rep}, nil
}

// verifyAnchor checks that lineNum has hash and produces actionable recovery
// diagnostics (scoped strictly to editable spans) if stale or out of bounds.
func verifyAnchor(text string, lines []docLine, spans []Span, raw string, lineNum int, hash string, spanLines int) error {
	if lineNum >= 1 && lineNum <= len(lines) && lines[lineNum-1].hash == hash {
		return nil
	}
	if lineNum < 1 || lineNum > len(lines) {
		return &Problem{
			Code:    "text_mismatch",
			Message: fmt.Sprintf("Anchor %s is out of range (the file has %d lines).", raw, len(lines)),
			Details: anchorRecovery(text, lines, spans, raw, min(max(1, lineNum), len(lines)), hash, spanLines),
		}
	}
	actual := fmt.Sprintf("%d#%s", lineNum, lines[lineNum-1].hash)
	details := anchorRecovery(text, lines, spans, raw, lineNum, hash, spanLines)
	if spans == nil || within(spans, Span{lines[lineNum-1].start, lines[lineNum-1].bodyEnd}) {
		details["actual"] = actual
	}
	return &Problem{
		Code:    "text_mismatch",
		Message: fmt.Sprintf("Anchor %s does not match the file. Use the current anchors in nearby or movedTo.", raw),
		Details: details,
	}
}

// anchorRecovery builds strictly selection-scoped nearby lines and shifted hash matches.
func anchorRecovery(text string, lines []docLine, spans []Span, raw string, around int, wantHash string, spanLines int) Fields {
	details := Fields{"expected": raw}
	if len(lines) == 0 {
		return details
	}
	lineEditable := func(idx int) bool {
		if spans == nil {
			return true
		}
		ln := lines[idx]
		return within(spans, Span{ln.start, ln.bodyEnd})
	}
	// Look for the same hash within ±50 lines (e.g. lines shifted after an earlier edit).
	var moved []string
	movedLine := 0
	lo := max(0, around-1-50)
	hi := min(len(lines)-1, around-1+50)
	for dist := 1; dist <= 50 && len(moved) < 3; dist++ {
		for _, idx := range []int{around - 1 - dist, around - 1 + dist} {
			if idx >= lo && idx <= hi && lineEditable(idx) && lines[idx].hash == wantHash {
				if movedLine == 0 {
					movedLine = idx + 1
				}
				moved = append(moved, fmt.Sprintf("%d#%s", idx+1, lines[idx].hash))
				if len(moved) == 3 {
					break
				}
			}
		}
	}
	if len(moved) > 0 {
		details["movedTo"] = moved
	}

	// Center nearby around movedLine when the line shifted, otherwise around the requested line.
	center := around
	if movedLine > 0 {
		center = movedLine
	}
	winLo := max(0, center-1-2)
	winHi := min(len(lines)-1, center-1+max(4, min(spanLines+2, 10)))
	var b strings.Builder
	for i := winLo; i <= winHi; i++ {
		if !lineEditable(i) {
			continue
		}
		body := text[lines[i].start:lines[i].bodyEnd]
		if i == 0 {
			body = strings.TrimPrefix(body, "\ufeff")
		}
		if len(body) > 100 {
			body = offset.Left(body, 100) + "…"
		}
		entry := fmt.Sprintf("%d#%s|%s", i+1, lines[i].hash, body)
		if b.Len() > 0 {
			if b.Len()+1+len(entry) > 500 {
				break
			}
			b.WriteByte('\n')
		}
		b.WriteString(entry)
	}
	if b.Len() > 0 {
		details["nearby"] = b.String()
	}
	return details
}
