package document

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"strings"
)

func (s *docxState) parseNotes(z *safeZip, notePath, elemName, prefix string) ([]docxBlock, error) {
	data, err := z.read(notePath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	var out []docxBlock
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return out, nil
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != elemName {
			continue
		}
		noteType := xmlAttr(se, "type")
		id := xmlAttr(se, "id")
		// The lines above the notes are notes too. Their type tells it, and not the ID: some
		// programs give the first real note a 0.
		if noteType != "" && noteType != "normal" || id == "" {
			_ = skipElement(dec)
			continue
		}
		blocks, err := s.readContainerBlocks(dec, 1)
		if err != nil {
			return nil, err
		}
		txt := strings.TrimSpace(joinDOCXBlocks(blocks))
		if txt != "" {
			out = append(out, docxBlock{
				text: fmt.Sprintf("[^%s%s]: %s", prefix, id, strings.ReplaceAll(txt, "\n\n", " ")),
				look: lookBlock{html: "<p><sup>" + html.EscapeString(prefix+id) + "</sup> " + linesOf(blocks) + "</p>"},
			})
		}
	}
}

func (s *docxState) parseComments(z *safeZip, commentsPath string) ([]docxBlock, error) {
	data, err := z.read(commentsPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	var out []docxBlock
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return out, nil
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "comment" {
			continue
		}
		author := strings.TrimSpace(xmlAttr(se, "author"))
		date := strings.TrimSpace(xmlAttr(se, "date"))
		if day, _, ok := strings.Cut(date, "T"); ok {
			date = day
		}
		blocks, err := s.readContainerBlocks(dec, 1)
		if err != nil {
			return nil, err
		}
		txt := strings.TrimSpace(joinDOCXBlocks(blocks))
		if txt == "" {
			continue
		}
		header, look := "Comment", "Comment"
		if author != "" && date != "" {
			header = fmt.Sprintf("**%s** (%s)", author, date)
			look = fmt.Sprintf("<strong>%s</strong> (%s)", html.EscapeString(author), html.EscapeString(date))
		} else if author != "" {
			header = fmt.Sprintf("**%s**", author)
			look = fmt.Sprintf("<strong>%s</strong>", html.EscapeString(author))
		}
		out = append(out, docxBlock{
			text: fmt.Sprintf("- %s: %s", header, strings.ReplaceAll(txt, "\n\n", " ")),
			look: lookBlock{html: look + ": " + linesOf(blocks), isPoint: true},
		})
	}
}

// linesOf shows paragraphs as the lines of one.
func linesOf(blocks []docxBlock) string {
	var lines []string
	for _, b := range blocks {
		line := strings.TrimSuffix(strings.TrimPrefix(b.look.html, "<p>"), "</p>")
		if line != "" {
			lines = append(lines, line)
		}
	}
	return strings.Join(lines, "<br>")
}
