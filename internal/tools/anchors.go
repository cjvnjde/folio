package tools

import (
	"fmt"
	"strconv"
	"strings"

	"folio/internal/offset"
	"folio/internal/vault"
)

// Unambiguous 32-character lowercase alphabet (10 bits per 2-char hash -> 1,024 buckets).
const anchorAlphabet = "0123456789abcdefghjkmnpqrstvwxyz"

// docLine holds byte boundaries and the 2-char content hash of one 1-based line.
type docLine struct {
	start   int // first byte of the line
	bodyEnd int // byte before \r\n or \n (or EOF)
	end     int // byte after \r\n or \n (or EOF)
	hash    string
}

// lineHash returns a deterministic 2-character content hash for a line body
// (without its line ending).
func lineHash(body string) string {
	var h uint32 = 2166136261
	for i := 0; i < len(body); i++ {
		h ^= uint32(body[i])
		h *= 16777619
	}
	v := (h ^ (h >> 10) ^ (h >> 20)) & 0x3ff
	return string([]byte{anchorAlphabet[v>>5], anchorAlphabet[v&31]})
}

// splitDocLines indexes all lines of text with their byte spans and hashes.
// For line 1, a leading UTF-8 BOM is excluded from the hash so asset edits match.
func splitDocLines(text string) []docLine {
	if text == "" {
		return nil
	}
	var out []docLine
	at := 0
	for raw := range strings.Lines(text) {
		body := strings.TrimRight(raw, "\r\n")
		hashed := body
		if len(out) == 0 {
			hashed = strings.TrimPrefix(hashed, "\ufeff")
		}
		out = append(out, docLine{
			start:   at,
			bodyEnd: at + len(body),
			end:     at + len(raw),
			hash:    lineHash(hashed),
		})
		at += len(raw)
	}
	return out
}

// FormatAnchored prefixes every line in text with "<line>#<hash>|", starting
// line numbering at startLine (1-based). Line endings and trailing-newline
// presence are preserved verbatim so StripAnchored round-trips losslessly.
func FormatAnchored(text string, startLine int) string {
	if text == "" {
		return ""
	}
	if startLine < 1 {
		startLine = 1
	}
	var b strings.Builder
	b.Grow(len(text) + 8*(1+strings.Count(text, "\n")))
	lineNum := startLine
	for raw := range strings.Lines(text) {
		body := strings.TrimRight(raw, "\r\n")
		hashed := body
		if lineNum == 1 {
			hashed = strings.TrimPrefix(hashed, "\ufeff")
		}
		b.WriteString(strconv.Itoa(lineNum))
		b.WriteByte('#')
		b.WriteString(lineHash(hashed))
		b.WriteByte('|')
		b.WriteString(raw)
		lineNum++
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

// cutAnchorPrefix parses a leading "<digits>#<2alnum>|" prefix on a line.
func cutAnchorPrefix(line string) (rest string, lineNum int, hash string, ok bool) {
	bar := strings.IndexByte(line, '|')
	if bar < 4 || bar > 16 {
		return line, 0, "", false
	}
	n, h, valid := parseAnchorToken(line[:bar])
	if !valid {
		return line, 0, "", false
	}
	return line[bar+1:], n, h, true
}

// parseAnchorToken parses "<digits>#<2chars>" (case-insensitive on hash).
func parseAnchorToken(s string) (line int, hash string, ok bool) {
	numPart, hashPart, found := strings.Cut(s, "#")
	if !found || len(numPart) == 0 || len(hashPart) != 2 {
		return 0, "", false
	}
	n, err := strconv.Atoi(numPart)
	if err != nil || n < 1 {
		return 0, "", false
	}
	hashPart = strings.ToLower(hashPart)
	for i := 0; i < 2; i++ {
		c := hashPart[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z')) {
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
	return parseAnchorToken(s)
}

// stripLeakedAnchors removes accidentally echoed "<line>#<hash>|" prefixes from
// replacement or quote text without disturbing legitimate notes about hashlines.
func stripLeakedAnchors(lines []docLine, text string, targetLines ...int) (string, bool) {
	if text == "" || !strings.Contains(text, "#") || !strings.Contains(text, "|") {
		return text, false
	}
	type parsedLine struct {
		raw     string
		rest    string
		lineNum int
		hash    string
		hasPref bool
		isEmpty bool
	}
	var parsed []parsedLine
	nonEmpty, prefixed := 0, 0
	realMatch, targetMatch := false, false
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
			if n >= 1 && n <= len(lines) && lines[n-1].hash == h {
				realMatch = true
			}
			for _, tn := range targetLines {
				if tn > 0 && (n == tn || n == tn+1) {
					targetMatch = true
				}
			}
		}
		parsed = append(parsed, pl)
	}
	if prefixed == 0 {
		return text, false
	}
	// Strip only when we have strong evidence of leaked anchors:
	// - every non-empty line carries a prefix AND at least one matches a real doc
	//   anchor or one of the edited anchor line numbers, OR
	// - an individual line literally matches a real doc line's (lineNum, hash).
	stripAll := nonEmpty > 0 && prefixed == nonEmpty && (realMatch || targetMatch)
	if !stripAll && !realMatch {
		return text, false
	}
	var b strings.Builder
	b.Grow(len(text))
	changed := false
	for _, pl := range parsed {
		if pl.hasPref && (stripAll || (pl.lineNum >= 1 && pl.lineNum <= len(lines) && lines[pl.lineNum-1].hash == pl.hash)) {
			b.WriteString(pl.rest)
			changed = true
		} else {
			b.WriteString(pl.raw)
		}
	}
	return b.String(), changed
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
	if endRaw != "" && eLine > sLine && !anchorMatches(lines, sLine, sHash, eLine, eHash) {
		if ns, ne, ok := uniqueShiftedRange(lines, spans, sLine, sHash, eLine, eHash); ok {
			sLine, eLine = ns, ne
		}
	}
	if err := verifyAnchor(doc.Text, lines, spans, startRaw, sLine, sHash, eLine-sLine); err != nil {
		return Edit{}, err
	}
	if endRaw != "" {
		if err := verifyAnchor(doc.Text, lines, spans, endRaw, eLine, eHash, 0); err != nil {
			return Edit{}, err
		}
	}

	// Build target line list for leak detection.
	var targets []int
	for n := sLine; n <= min(eLine, sLine+128); n++ {
		targets = append(targets, n)
	}
	rep, _ := stripLeakedAnchors(lines, replacement, targets...)
	if doc.Kind == vault.KindAsset {
		rep = strings.TrimPrefix(rep, "\ufeff")
	}

	from := lines[sLine-1].start
	if doc.Kind == vault.KindAsset && sLine == 1 && strings.HasPrefix(doc.Text, "\ufeff") {
		from = len("\ufeff")
	}
	if rep == "" {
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

	eol := eolOf(doc.Text)
	rep = withBreaksOf(doc.Text, rep)
	// Models may or may not include a single trailing newline for the last replaced line.
	rep = strings.TrimSuffix(rep, eol)
	span := Span{From: from, To: lines[eLine-1].bodyEnd}
	if spans != nil && !within(spans, span) {
		return Edit{}, errOutside
	}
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
	if endRaw != "" && eLine > sLine && !anchorMatches(lines, sLine, sHash, eLine, eHash) {
		if ns, ne, ok := uniqueShiftedRange(lines, spans, sLine, sHash, eLine, eHash); ok {
			sLine, eLine = ns, ne
		}
	}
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
	if stripped, changed := stripLeakedAnchors(lines, expected, targets...); changed && stripped != "" {
		expected = stripped
	}
	replacement, _ = stripLeakedAnchors(lines, replacement, targets...)

	// Trim trailing single newline from expected/replacement if the model matched the
	// body of lines[sLine..eLine] with a trailing newline while the last line lacks one.
	scoped := *c
	scoped.Changes = narrowEditable{Changes: c.Changes, spans: allowed}
	at, err := scoped.Locate(doc, Quote{expected, from})
	if err != nil {
		// If expected had a trailing newline that exceeded the end of the file, retry without it.
		eol := eolOf(doc.Text)
		if trimmed := strings.TrimSuffix(withBreaksOf(doc.Text, expected), eol); trimmed != "" && trimmed != expected {
			if at2, err2 := scoped.Locate(doc, Quote{trimmed, from}); err2 == nil {
				rep := strings.TrimSuffix(withBreaksOf(doc.Text, replacement), eol)
				text := doc.Text
				return Edit{at2, inPlaceOf(text[at2.From:at2.To], trimmed, rep)}, nil
			}
		}
		return Edit{}, err
	}
	text := doc.Text
	return Edit{at, inPlaceOf(text[at.From:at.To], withBreaksOf(text, expected), withBreaksOf(text, replacement))}, nil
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
	eol := eolOf(doc.Text)
	trimmed := strings.TrimSpace(afterRaw)
	if trimmed == "0" || strings.EqualFold(trimmed, "top") {
		rep, _ := stripLeakedAnchors(lines, replacement, 1)
		if doc.Kind == vault.KindAsset {
			rep = strings.TrimPrefix(rep, "\ufeff")
		}
		rep = strings.TrimSuffix(withBreaksOf(doc.Text, rep), eol)
		at := 0
		if doc.Kind == vault.KindAsset && strings.HasPrefix(doc.Text, "\ufeff") {
			at = len("\ufeff")
		}
		if spans != nil && !within(spans, Span{at, at}) {
			return Edit{}, errOutside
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
	rep, _ := stripLeakedAnchors(lines, replacement, aLine, aLine+1)
	if doc.Kind == vault.KindAsset {
		rep = strings.TrimPrefix(rep, "\ufeff")
	}
	rep = strings.TrimSuffix(withBreaksOf(doc.Text, rep), eol)

	ln := lines[aLine-1]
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

func anchorMatches(lines []docLine, sLine int, sHash string, eLine int, eHash string) bool {
	return sLine >= 1 && eLine <= len(lines) && lines[sLine-1].hash == sHash && lines[eLine-1].hash == eHash
}

// uniqueShiftedRange relocates a multi-line start..end pair when lines above
// shifted by a constant offset (for example after an earlier turn in the same
// chat) and exactly one shift within ±50 lines matches both endpoint hashes
// inside editable spans.
func uniqueShiftedRange(lines []docLine, spans []Span, sLine int, sHash string, eLine int, eHash string) (int, int, bool) {
	const maxShift = 50
	found, foundS, foundE := 0, 0, 0
	for d := -maxShift; d <= maxShift; d++ {
		if d == 0 {
			continue
		}
		ns, ne := sLine+d, eLine+d
		if ns < 1 || ne > len(lines) {
			continue
		}
		if lines[ns-1].hash != sHash || lines[ne-1].hash != eHash {
			continue
		}
		if spans != nil && !within(spans, Span{lines[ns-1].start, lines[ne-1].bodyEnd}) {
			continue
		}
		found++
		if found > 1 {
			return 0, 0, false
		}
		foundS, foundE = ns, ne
	}
	return foundS, foundE, found == 1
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
