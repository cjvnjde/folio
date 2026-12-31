package ai

import (
	"path"
	"strings"
	"unicode/utf8"

	"folio/internal/offset"
)

type searchChunk struct {
	text    string
	page    int
	fromOff int
	excerpt string
}

// chunkNote splits a Markdown note into heading-aware, overlapping chunks suitable for
// multilingual embedding models (typically 512+ token context windows).
func chunkNote(notePath, text string) []searchChunk {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return nil
	}
	title := strings.TrimSuffix(path.Base(notePath), path.Ext(notePath))

	type section struct {
		heading string
		start   int // byte offset in text
		body    string
	}
	var sections []section
	curHeading := ""
	curStart := 0
	var curBuf strings.Builder

	flush := func(nextStart int) {
		body := strings.TrimSpace(curBuf.String())
		if body != "" {
			sections = append(sections, section{heading: curHeading, start: curStart, body: body})
		}
		curBuf.Reset()
		curStart = nextStart
	}

	pos := 0
	for line := range strings.SplitAfterSeq(text, "\n") {
		lt := strings.TrimLeft(line, " \t")
		if strings.HasPrefix(lt, "#") {
			hashes := 0
			for hashes < len(lt) && hashes < 6 && lt[hashes] == '#' {
				hashes++
			}
			if hashes > 0 && hashes < len(lt) && (lt[hashes] == ' ' || lt[hashes] == '\t') {
				flush(pos)
				curHeading = strings.TrimSpace(lt[hashes:])
			}
		}
		curBuf.WriteString(line)
		pos += len(line)
	}
	flush(pos)

	var chunks []searchChunk
	for _, sec := range sections {
		prefix := title
		if sec.heading != "" {
			prefix += " — " + sec.heading
		}
		parts := splitRunes(sec.body, chunkMaxRunes, chunkOverlapRunes)
		for pi, part := range parts {
			partText := strings.TrimSpace(part.text)
			if partText == "" {
				continue
			}
			byteAt := min(sec.start+part.byteOff, len(text))
			if pi == 0 {
				byteAt = sec.start
			}
			chunks = append(chunks, searchChunk{
				text:    prefix + "\n\n" + partText,
				fromOff: offset.UTF16(text[:byteAt]),
				excerpt: makeExcerpt(partText),
			})
		}
	}
	return chunks
}

// chunkDocument splits extracted PDF pages or document sections into overlapping chunks,
// preserving 1-indexed page numbers for PDFs.
func chunkDocument(docPath, docTitle string, sections []string, isPDF bool) []searchChunk {
	label := strings.TrimSpace(docTitle)
	if label == "" {
		label = strings.TrimSuffix(path.Base(docPath), path.Ext(docPath))
	}
	var chunks []searchChunk
	for i, secText := range sections {
		trimmed := strings.TrimSpace(secText)
		if trimmed == "" {
			continue
		}
		page := 0
		if isPDF {
			page = i + 1
		}
		parts := splitRunes(trimmed, chunkMaxRunes, chunkOverlapRunes)
		for _, part := range parts {
			partText := strings.TrimSpace(part.text)
			if partText == "" {
				continue
			}
			chunks = append(chunks, searchChunk{
				text:    label + "\n\n" + partText,
				page:    page,
				excerpt: makeExcerpt(partText),
			})
		}
	}
	return chunks
}

type runeSlice struct {
	text    string
	byteOff int
}

func splitRunes(s string, maxRunes, overlap int) []runeSlice {
	if utf8.RuneCountInString(s) <= maxRunes {
		return []runeSlice{{text: s, byteOff: 0}}
	}
	// Map rune indices to byte offsets once.
	offsets := make([]int, 0, utf8.RuneCountInString(s)+1)
	for i := range s {
		offsets = append(offsets, i)
	}
	offsets = append(offsets, len(s))
	total := len(offsets) - 1

	var out []runeSlice
	for start := 0; start < total; {
		end := min(start+maxRunes, total)
		// Prefer breaking on a newline or space near the end of the window.
		if end < total {
			limit := max(start+maxRunes/2, end-200)
			for probe := end; probe > limit; probe-- {
				b := s[offsets[probe-1]]
				if b == '\n' || b == ' ' {
					end = probe
					break
				}
			}
		}
		out = append(out, runeSlice{text: s[offsets[start]:offsets[end]], byteOff: offsets[start]})
		if end >= total {
			break
		}
		start = max(start+1, end-overlap)
	}
	return out
}

func makeExcerpt(text string) string {
	collapsed := strings.Join(strings.Fields(text), " ")
	if len(collapsed) <= 200 {
		return collapsed
	}
	cut := offset.Left(collapsed, 196)
	if sp := strings.LastIndexByte(cut, ' '); sp > 120 {
		cut = cut[:sp]
	}
	return cut + "…"
}
