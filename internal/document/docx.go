package document

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"io"
	"path"
	"strings"
)

func parseDOCX(ctx context.Context, data []byte) (Document, error) {
	doc, _, err := readDOCX(ctx, data, false)
	return doc, err
}

// readDOCX reads a Word file, and with look also what it looks like.
func readDOCX(ctx context.Context, data []byte, look bool) (Document, []Part, error) {
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, nil, err
	}
	docPath, err := docxMainPath(z)
	if err != nil {
		return Document{}, nil, err
	}
	docXML, err := z.read(docPath)
	if err != nil {
		if errors.Is(err, errMissingEntry) {
			return Document{}, nil, ErrBroken
		}
		return Document{}, nil, err
	}
	if err := ctx.Err(); err != nil {
		return Document{}, nil, err
	}

	docDir := path.Dir(docPath)
	if docDir == "." {
		docDir = ""
	}
	rels, err := z.readRels(relsPathFor(docPath))
	if err != nil {
		return Document{}, nil, err
	}
	hyperlinks := make(map[string]string)
	pictures := make(map[string]string)
	stylesPath := resolveRelPath(docDir, "styles.xml")
	numberingPath := resolveRelPath(docDir, "numbering.xml")
	footnotesPath := resolveRelPath(docDir, "footnotes.xml")
	endnotesPath := resolveRelPath(docDir, "endnotes.xml")
	commentsPath := resolveRelPath(docDir, "comments.xml")
	for _, r := range rels {
		switch {
		case strings.HasSuffix(r.Type, "/hyperlink") && strings.EqualFold(r.TargetMode, "External"):
			hyperlinks[r.ID] = r.Target
		case strings.HasSuffix(r.Type, "/image") && !strings.EqualFold(r.TargetMode, "External"):
			pictures[r.ID] = resolveRelPath(docDir, r.Target)
		case strings.HasSuffix(r.Type, "/styles"):
			stylesPath = resolveRelPath(docDir, r.Target)
		case strings.HasSuffix(r.Type, "/numbering"):
			numberingPath = resolveRelPath(docDir, r.Target)
		case strings.HasSuffix(r.Type, "/footnotes"):
			footnotesPath = resolveRelPath(docDir, r.Target)
		case strings.HasSuffix(r.Type, "/endnotes"):
			endnotesPath = resolveRelPath(docDir, r.Target)
		case strings.HasSuffix(r.Type, "/comments"):
			commentsPath = resolveRelPath(docDir, r.Target)
		}
	}

	styles, err := parseDOCXStyles(z, stylesPath)
	if err != nil {
		return Document{}, nil, err
	}
	numbering, err := parseDOCXNumbering(z, numberingPath)
	if err != nil {
		return Document{}, nil, err
	}

	state := &docxState{
		ctx:        ctx,
		styles:     styles,
		numbering:  numbering,
		hyperlinks: hyperlinks,
		pictures:   pictures,
	}
	if look {
		state.album = albumOf(z)
	}

	bodyBlocks, err := state.parseBlocks(docXML, "body")
	if err != nil {
		return Document{}, nil, err
	}
	parts := docxParts{}
	parts.add(bodyBlocks)
	var sections []string
	if mainText := joinDOCXBlocks(bodyBlocks); mainText != "" {
		sections = append(sections, mainText)
	}

	if footnotes, err := state.parseNotes(z, footnotesPath, "footnote", ""); err != nil {
		return Document{}, nil, err
	} else if len(footnotes) > 0 {
		sections = append(sections, "## Footnotes\n\n"+textOf(footnotes, "\n"))
		parts.list("Footnotes", footnotes)
	}
	if endnotes, err := state.parseNotes(z, endnotesPath, "endnote", "e"); err != nil {
		return Document{}, nil, err
	} else if len(endnotes) > 0 {
		sections = append(sections, "## Endnotes\n\n"+textOf(endnotes, "\n"))
		parts.list("Endnotes", endnotes)
	}
	if comments, err := state.parseComments(z, commentsPath); err != nil {
		return Document{}, nil, err
	} else if len(comments) > 0 {
		sections = append(sections, "## Comments\n\n"+textOf(comments, "\n"))
		parts.list("Comments", comments)
	}

	fullText := tidyText(strings.Join(sections, "\n\n"))
	if len(fullText) > textLimit {
		return Document{}, nil, ErrTooLarge
	}

	title := z.readCoreTitle()
	if title == "" {
		title = firstHeading(fullText)
	}

	return Document{
		Format: FormatDOCX,
		Title:  cleanTitle(title),
		Sections: []Section{
			{Text: fullText},
		},
	}, parts.done(look), nil
}

// docxParts groups the blocks of a Word file as splitDOCXSections cuts their text.
type docxParts struct {
	parts  []Part
	blocks []lookBlock // of the last part
	begun  bool        // There is text before the next block.
}

func (p *docxParts) add(blocks []docxBlock) {
	for _, b := range blocks {
		first := true
		for line := range strings.SplitSeq(b.text, "\n") {
			level := headingLevel(line)
			if level > 0 && p.begun || len(p.parts) == 0 {
				p.close()
				p.parts = append(p.parts, Part{})
			}
			if level > 0 {
				last := &p.parts[len(p.parts)-1]
				last.Level, last.Name = level, cleanTitle(strings.TrimLeft(line, "# \t"))
			}
			p.begun = p.begun || strings.TrimSpace(line) != ""
			// A line inside a paragraph can look like a heading, but the paragraph stays whole.
			if first {
				p.blocks = append(p.blocks, b.look)
				first = false
			}
		}
	}
}

// list adds what Word keeps apart from the text, below a heading of its own.
func (p *docxParts) list(name string, blocks []docxBlock) {
	p.add([]docxBlock{{text: "## " + name, look: lookBlock{html: "<h2>" + name + "</h2>"}}})
	for _, b := range blocks {
		p.blocks = append(p.blocks, b.look)
	}
}

func (p *docxParts) close() {
	if len(p.parts) > 0 {
		p.parts[len(p.parts)-1].HTML = htmlOf(p.blocks)
	}
	p.blocks = nil
}

func (p *docxParts) done(look bool) []Part {
	if !look {
		return nil
	}
	p.close()
	return p.parts
}

func textOf(blocks []docxBlock, between string) string {
	texts := make([]string, len(blocks))
	for i, b := range blocks {
		texts[i] = b.text
	}
	return strings.Join(texts, between)
}

func docxMainPath(z *safeZip) (string, error) {
	rels, err := z.readRels("_rels/.rels")
	if err != nil {
		return "", err
	}
	for _, r := range rels {
		if strings.HasSuffix(r.Type, "/officeDocument") && r.Target != "" {
			p := resolveRelPath("", r.Target)
			if z.has(p) {
				return p, nil
			}
		}
	}
	if z.has("word/document.xml") {
		return "word/document.xml", nil
	}
	return "", ErrBroken
}

type docxState struct {
	ctx        context.Context
	styles     map[string]docxStyle
	numbering  docxNumbering
	hyperlinks map[string]string
	pictures   map[string]string // the files of the pictures
	album      *album            // for somebody who looks at it
	emitted    int
	tableCells int
}

type docxBlock struct {
	text   string
	isList bool
	look   lookBlock
}

// addBytes counts text, so that the limit is known before the memory is full.
func (s *docxState) addBytes(n int) error {
	s.emitted += n
	if s.emitted > textLimit {
		return ErrTooLarge
	}
	return nil
}

// parseBlocks walks children of containerTag (e.g. "body") and extracts blocks.
func (s *docxState) parseBlocks(data []byte, containerTag string) ([]docxBlock, error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return nil, nil
		}
		if err != nil {
			return nil, ErrBroken
		}
		if se, ok := tok.(xml.StartElement); ok && se.Name.Local == containerTag {
			return s.readContainerBlocks(dec, 1)
		}
	}
}

func (s *docxState) readContainerBlocks(dec *xml.Decoder, depth int) ([]docxBlock, error) {
	if depth > maxXMLDepth {
		return nil, ErrTooLarge
	}
	var blocks []docxBlock
	for {
		if err := s.ctx.Err(); err != nil {
			return nil, err
		}
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return blocks, nil
		}
		if err != nil {
			return nil, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "p":
				pBlocks, err := s.readParagraph(dec, depth+1)
				if err != nil {
					return nil, err
				}
				blocks = append(blocks, pBlocks...)
			case "tbl":
				tblBlock, err := s.readTable(dec, depth+1)
				if err != nil {
					return nil, err
				}
				if tblBlock.text != "" || tblBlock.look.html != "" {
					blocks = append(blocks, tblBlock)
				}
			case "sdt", "sdtContent", "customXml", "smartTag", "ins":
				sub, err := s.readContainerBlocks(dec, depth+1)
				if err != nil {
					return nil, err
				}
				blocks = append(blocks, sub...)
			case "AlternateContent":
				sub, err := s.readAlternateBlocks(dec, depth+1)
				if err != nil {
					return nil, err
				}
				blocks = append(blocks, sub...)
			default:
				if err := skipElement(dec); err != nil {
					return nil, err
				}
			}
		case xml.EndElement:
			return blocks, nil
		}
	}
}

func (s *docxState) readAlternateBlocks(dec *xml.Decoder, depth int) ([]docxBlock, error) {
	var choice, fallback []docxBlock
	hasChoice := false
	for {
		tok, err := dec.Token()
		if err != nil {
			return nil, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "Choice":
				hasChoice = true
				b, err := s.readContainerBlocks(dec, depth+1)
				if err != nil {
					return nil, err
				}
				choice = append(choice, b...)
			case "Fallback":
				if hasChoice {
					if err := skipElement(dec); err != nil {
						return nil, err
					}
				} else {
					b, err := s.readContainerBlocks(dec, depth+1)
					if err != nil {
						return nil, err
					}
					fallback = append(fallback, b...)
				}
			default:
				if err := skipElement(dec); err != nil {
					return nil, err
				}
			}
		case xml.EndElement:
			if hasChoice {
				return choice, nil
			}
			return fallback, nil
		}
	}
}

func joinDOCXBlocks(blocks []docxBlock) string {
	var b strings.Builder
	for i, blk := range blocks {
		if blk.text == "" {
			continue
		}
		if b.Len() > 0 {
			if i > 0 && blocks[i-1].isList && blk.isList {
				b.WriteByte('\n')
			} else {
				b.WriteString("\n\n")
			}
		}
		b.WriteString(blk.text)
	}
	return b.String()
}
