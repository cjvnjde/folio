package document

import (
	"bytes"
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	maxDOCXTableCols  = 200
	maxDOCXTableCells = 100_000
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

type docxStyleInfo struct {
	name    string
	basedOn string
	docxStyle
}

// docxStyle is what a paragraph gets from its style.
type docxStyle struct {
	heading int    // 1..6, or 0 for other text
	numID   string // of its list, such as that of "List Bullet"
	ilvl    int
}

var headingStyleRe = regexp.MustCompile(`(?i)^heading\s*([1-6])$`)

func parseDOCXStyles(z *safeZip, stylesPath string) (map[string]docxStyle, error) {
	data, err := z.read(stylesPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	raw := make(map[string]docxStyleInfo)
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "style" {
			continue
		}
		id := xmlAttr(se, "styleId")
		if id == "" {
			continue
		}
		info := docxStyleInfo{}
		depth := 1
		for depth > 0 {
			t, err := dec.Token()
			if err != nil {
				break
			}
			switch v := t.(type) {
			case xml.StartElement:
				depth++
				switch v.Name.Local {
				case "name":
					info.name = xmlAttr(v, "val")
				case "basedOn":
					info.basedOn = xmlAttr(v, "val")
				case "outlineLvl":
					if n, err := strconv.Atoi(xmlAttr(v, "val")); err == nil && n >= 0 && n <= 5 {
						info.heading = n + 1
					}
				case "numId":
					info.numID = xmlAttr(v, "val")
				case "ilvl":
					info.ilvl, _ = strconv.Atoi(xmlAttr(v, "val"))
				}
			case xml.EndElement:
				depth--
			}
		}
		raw[id] = info
	}

	styles := make(map[string]docxStyle, len(raw))
	var resolve func(id string, seen map[string]bool) docxStyle
	resolve = func(id string, seen map[string]bool) docxStyle {
		if style, ok := styles[id]; ok {
			return style
		}
		if seen[id] {
			return docxStyle{}
		}
		seen[id] = true
		info, ok := raw[id]
		if !ok {
			return docxStyle{heading: headingLevelFromName(id)}
		}
		style := info.docxStyle
		style.heading = cmp.Or(style.heading, headingLevelFromName(info.name), headingLevelFromName(id))
		if info.basedOn != "" && (style.heading == 0 || style.numID == "") {
			base := resolve(info.basedOn, seen)
			style.heading = cmp.Or(style.heading, base.heading)
			if style.numID == "" {
				style.numID, style.ilvl = base.numID, cmp.Or(style.ilvl, base.ilvl)
			}
		}
		styles[id] = style
		return style
	}
	for id := range raw {
		resolve(id, map[string]bool{})
	}
	return styles, nil
}

func headingLevelFromName(name string) int {
	name = strings.TrimSpace(name)
	if m := headingStyleRe.FindStringSubmatch(name); len(m) == 2 {
		n, _ := strconv.Atoi(m[1])
		return n
	}
	switch strings.ToLower(name) {
	case "title":
		return 1
	case "subtitle":
		return 2
	default:
		return 0
	}
}

// docxNumbering maps numId -> ilvl -> ordered (true for numbered, false for bullet).
type docxNumbering map[string]map[int]bool

func parseDOCXNumbering(z *safeZip, numPath string) (docxNumbering, error) {
	data, err := z.read(numPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	abstract := make(map[string]map[int]bool)
	numToAbstract := make(map[string]string)

	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch se.Name.Local {
		case "abstractNum":
			absID := xmlAttr(se, "abstractNumId")
			lvls := make(map[int]bool)
			curLvl := -1
			depth := 1
			for depth > 0 {
				t, err := dec.Token()
				if err != nil {
					break
				}
				switch v := t.(type) {
				case xml.StartElement:
					depth++
					switch v.Name.Local {
					case "lvl":
						if n, err := strconv.Atoi(xmlAttr(v, "ilvl")); err == nil {
							curLvl = n
						}
					case "numFmt":
						if curLvl >= 0 {
							fmtVal := strings.ToLower(xmlAttr(v, "val"))
							lvls[curLvl] = fmtVal != "bullet" && fmtVal != "none" && fmtVal != ""
						}
					}
				case xml.EndElement:
					depth--
					if v.Name.Local == "lvl" {
						curLvl = -1
					}
				}
			}
			abstract[absID] = lvls
		case "num":
			numID := xmlAttr(se, "numId")
			depth := 1
			for depth > 0 {
				t, err := dec.Token()
				if err != nil {
					break
				}
				switch v := t.(type) {
				case xml.StartElement:
					depth++
					if v.Name.Local == "abstractNumId" {
						numToAbstract[numID] = xmlAttr(v, "val")
					}
				case xml.EndElement:
					depth--
				}
			}
		}
	}

	out := make(docxNumbering, len(numToAbstract))
	for numID, absID := range numToAbstract {
		if lvls, ok := abstract[absID]; ok {
			out[numID] = lvls
		}
	}
	return out, nil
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

func (s *docxState) readParagraph(dec *xml.Decoder, depth int) ([]docxBlock, error) {
	if depth > maxXMLDepth {
		return nil, ErrTooLarge
	}
	var (
		styleID    string
		outlineLvl int
		hasNumPr   bool
		numID      string
		ilvl       int
		inline     lineText
		extras     []docxBlock // text boxes inside drawings
		drawn      Picture     // what a drawing says about its picture before that comes
	)
	if s.album != nil {
		inline.look = &bytes.Buffer{}
	}
	// All text counts before it is written: a few bytes can ask for a long link again and again.
	write := func(text string) error {
		if err := s.addBytes(len(text)); err != nil {
			return err
		}
		inline.add(text)
		return nil
	}
	// put is for the elements that stand for a sign or a number.
	put := func(text string) error {
		if err := write(text); err != nil {
			return err
		}
		return skipElement(dec)
	}

	var walkInline func(curDepth int, insideLink bool) error
	walkInline = func(curDepth int, insideLink bool) error {
		if curDepth > maxXMLDepth {
			return ErrTooLarge
		}
		for {
			if err := s.ctx.Err(); err != nil {
				return err
			}
			tok, err := dec.Token()
			if err != nil {
				return ErrBroken
			}
			switch v := tok.(type) {
			case xml.StartElement:
				switch v.Name.Local {
				case "pPr":
					if err := readPPr(dec, &styleID, &outlineLvl, &hasNumPr, &numID, &ilvl); err != nil {
						return err
					}
				case "del", "moveFrom", "instrText", "fldData", "delText", "bookmarkStart", "bookmarkEnd", "proofErr":
					if err := skipElement(dec); err != nil {
						return err
					}
				case "r":
					inline.format(marks{})
					if err := walkInline(curDepth+1, insideLink); err != nil {
						return err
					}
					inline.format(marks{})
				case "rPr":
					format, err := readRPr(dec)
					if err != nil {
						return err
					}
					inline.format(format)
				case "oMath":
					formula, err := readFormula(dec)
					if err != nil {
						return err
					}
					if err := write(formula); err != nil {
						return err
					}
				case "t":
					txt, err := readCharData(dec)
					if err != nil {
						return err
					}
					if err := write(txt); err != nil {
						return err
					}
				case "tab", "ptab":
					if err := put("\t"); err != nil {
						return err
					}
				case "sym":
					if err := put(symbolText(xmlAttr(v, "font"), xmlAttr(v, "char"))); err != nil {
						return err
					}
				case "br", "cr":
					if err := put("\n"); err != nil {
						return err
					}
				case "noBreakHyphen":
					if err := put("-"); err != nil {
						return err
					}
				case "footnoteReference", "endnoteReference":
					mark := ""
					if id := xmlAttr(v, "id"); id != "" {
						mark = "[^" + id + "]"
						if v.Name.Local == "endnoteReference" {
							mark = "[^e" + id + "]"
						}
					}
					if err := s.addBytes(len(mark)); err != nil {
						return err
					}
					if mark != "" {
						inline.addAs(mark, "<sup>"+html.EscapeString(strings.Trim(mark, "[^]"))+"</sup>")
					}
					if err := skipElement(dec); err != nil {
						return err
					}
				case "extent", "docPr", "blip", "imagedata":
					if s.album != nil {
						if err := s.readDrawing(v, &drawn, &inline); err != nil {
							return err
						}
					}
					if err := walkInline(curDepth+1, insideLink); err != nil {
						return err
					}
				case "hyperlink":
					rID := xmlRelID(v)
					href := s.hyperlinks[rID]
					inline.settle()
					before, lookBefore := inline.Len(), 0
					if inline.look != nil {
						lookBefore = inline.look.Len()
					}
					if err := walkInline(curDepth+1, true); err != nil {
						return err
					}
					inline.settle()
					if inline.look != nil && !insideLink && isWebAddress(href) && inline.look.Len() > lookBefore {
						if err := s.addBytes(len(href)); err != nil {
							return err
						}
						content := string(inline.look.Bytes()[lookBefore:])
						inline.look.Truncate(lookBefore)
						inline.look.WriteString(`<a href="` + html.EscapeString(href) + `">` + content + `</a>`)
					}
					if href != "" && !insideLink {
						raw := string(inline.Bytes()[before:])
						label := strings.TrimSpace(raw)
						if label != "" && label != href {
							if err := s.addBytes(len(href) + 4); err != nil {
								return err
							}
							lead := raw[:len(raw)-len(strings.TrimLeft(raw, " \t"))]
							trail := raw[len(strings.TrimRight(raw, " \t")):]
							inline.Truncate(before)
							inline.WriteString(lead + "[" + label + "](" + href + ")" + trail)
						}
					}
				case "txbxContent":
					boxBlocks, err := s.readContainerBlocks(dec, curDepth+1)
					if err != nil {
						return err
					}
					extras = append(extras, boxBlocks...)
				case "AlternateContent":
					// Choose Choice if present, else Fallback, never both.
					hasChoice := false
				altLoop:
					for {
						at, err := dec.Token()
						if err != nil {
							return ErrBroken
						}
						switch av := at.(type) {
						case xml.StartElement:
							switch av.Name.Local {
							case "Choice":
								hasChoice = true
								if err := walkInline(curDepth+1, insideLink); err != nil {
									return err
								}
							case "Fallback":
								if hasChoice {
									if err := skipElement(dec); err != nil {
										return err
									}
								} else if err := walkInline(curDepth+1, insideLink); err != nil {
									return err
								}
							default:
								if err := skipElement(dec); err != nil {
									return err
								}
							}
						case xml.EndElement:
							break altLoop
						}
					}
				default:
					// Descend into runs (<w:r>), <w:ins>, <m:oMath>, <w:drawing>, <w:sdt>, etc.
					if err := walkInline(curDepth+1, insideLink); err != nil {
						return err
					}
				}
			case xml.EndElement:
				return nil
			}
		}
	}

	if err := walkInline(depth, false); err != nil {
		return nil, err
	}
	inline.settle()

	var out []docxBlock
	text := strings.TrimSpace(inline.String())
	if text != "" {
		style, ok := s.styles[styleID]
		if !ok {
			style.heading = headingLevelFromName(styleID)
		}
		heading := cmp.Or(outlineLvl, style.heading)
		if numID == "" {
			numID, ilvl = style.numID, cmp.Or(ilvl, style.ilvl)
		}
		block := docxBlock{}
		switch {
		case heading >= 1 && heading <= 6:
			singleLine := strings.Join(strings.Fields(text), " ")
			block.text = strings.Repeat("#", heading) + " " + singleLine
			block.look.html = fmt.Sprintf("<h%d>%s</h%d>", heading, inline.html(), heading)
		case (hasNumPr || numID != "") && numID != "0":
			indent := strings.Repeat("  ", min(max(ilvl, 0), 6))
			marker := "- "
			if lvls, ok := s.numbering[numID]; ok && lvls[ilvl] {
				marker = "1. "
			}
			block.text = indent + marker + text
			block.isList = true
			block.look = lookBlock{html: inline.html(), isPoint: true, level: min(max(ilvl, 0), 6), ordered: marker == "1. ", list: numID}
		default:
			block.text = text
			block.look.html = "<p>" + inline.html() + "</p>"
		}
		if err := s.addBytes(len(block.text) - len(text) + 2); err != nil {
			return nil, err
		}
		out = append(out, block)
	} else if inline.pictures > 0 {
		out = append(out, docxBlock{look: lookBlock{html: "<p>" + inline.html() + "</p>"}})
	}
	out = append(out, extras...)
	return out, nil
}

// readDrawing takes a picture into the line. Its size and what it shows come before it.
func (s *docxState) readDrawing(v xml.StartElement, drawn *Picture, inline *lineText) error {
	pixels := func(name string) int {
		n, _ := strconv.Atoi(xmlAttr(v, name))
		return n / emuPerPixel
	}
	id := ""
	switch v.Name.Local {
	case "extent":
		*drawn = Picture{Width: pixels("cx"), Height: pixels("cy")}
		return nil
	case "docPr":
		drawn.Alt = xmlAttr(v, "descr")
		return nil
	case "blip":
		id = xmlAttr(v, "embed")
	case "imagedata": // as older versions of Word write it
		*drawn = Picture{Alt: xmlAttr(v, "title")}
		id = xmlRelID(v)
	}
	name := s.pictures[id]
	if name == "" {
		return nil
	}
	look := noPicture
	if picture, ok := s.album.picture(name, drawn.Alt, drawn.Width, drawn.Height); ok {
		look = picture.html()
	}
	inline.addPicture(look)
	return s.addBytes(len(look))
}

// readProperties goes through what an element has as its properties. Where Word tracks a change of
// them, it keeps those from before inside, and they don't count any more.
func readProperties(dec *xml.Decoder, property func(name, value string)) error {
	for depth := 1; depth > 0; {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if strings.HasSuffix(v.Name.Local, "PrChange") {
				if err := skipElement(dec); err != nil {
					return err
				}
				continue
			}
			depth++
			property(v.Name.Local, xmlAttr(v, "val"))
		case xml.EndElement:
			depth--
		}
	}
	return nil
}

// readRPr tells how a run looks, and whether it stands above the line.
func readRPr(dec *xml.Decoder) (format marks, err error) {
	err = readProperties(dec, func(name, value string) {
		on := value != "0" && value != "false" && value != "none" && value != "off"
		switch name {
		case "rStyle":
			format.bold = format.bold || strings.EqualFold(value, "Strong")
			format.italic = format.italic || strings.EqualFold(value, "Emphasis")
		case "b":
			format.bold = on
		case "i":
			format.italic = on
		case "u":
			format.under = on
		case "strike", "dstrike":
			format.struck = on
		case "vertAlign":
			format.raised, format.lowered = value == "superscript", value == "subscript"
		}
	})
	return format, err
}

func readPPr(dec *xml.Decoder, styleID *string, outlineLvl *int, hasNumPr *bool, numID *string, ilvl *int) error {
	return readProperties(dec, func(name, value string) {
		switch name {
		case "pStyle":
			*styleID = value
		case "outlineLvl":
			if n, err := strconv.Atoi(value); err == nil && n >= 0 && n <= 5 {
				*outlineLvl = n + 1
			}
		case "numPr":
			*hasNumPr = true
		case "ilvl":
			if n, err := strconv.Atoi(value); err == nil {
				*ilvl = n
			}
		case "numId":
			*numID = value
		}
	})
}

func (s *docxState) readTable(dec *xml.Decoder, depth int) (docxBlock, error) {
	if depth > maxXMLDepth {
		return docxBlock{}, ErrTooLarge
	}
	var rows []docxRow
	if err := s.readTableRows(dec, depth, &rows); err != nil {
		return docxBlock{}, err
	}
	texts, looks := make([][]string, len(rows)), make([][]lookCell, len(rows))
	for i, row := range rows {
		texts[i], looks[i] = row.cells, row.looks
	}
	// The text of the cells counts already.
	if err := s.addBytes(tableMarks(texts)); err != nil {
		return docxBlock{}, err
	}
	block := docxBlock{text: formatMarkdownTable(texts)}
	if s.album != nil {
		block.look.html = tableHTML(looks)
	}
	return block, nil
}

type docxRow struct {
	cells []string
	looks []lookCell
	gone  bool // somebody deleted it, as a change that Word tracks
}

// add puts a cell at the end of a row. One that is wider than a column takes the place of several.
func (s *docxState) add(row *docxRow, text string, look lookCell) error {
	if len(row.cells) >= maxDOCXTableCols {
		return nil
	}
	for i := range min(look.span, maxDOCXTableCols-len(row.cells)) {
		if i > 0 {
			text = ""
		}
		row.cells = append(row.cells, text)
		s.tableCells++
	}
	row.looks = append(row.looks, look)
	if s.tableCells > maxDOCXTableCells {
		return ErrTooLarge
	}
	return nil
}

// aroundRows are elements that Word puts around rows and cells of a table: those of a form,
// of a list that repeats itself, and what somebody inserted.
var aroundRows = []string{"sdt", "sdtContent", "customXml", "ins"}

func (s *docxState) readTableRows(dec *xml.Decoder, depth int, rows *[]docxRow) error {
	if depth > maxXMLDepth {
		return ErrTooLarge
	}
	for {
		if err := s.ctx.Err(); err != nil {
			return err
		}
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch {
			case v.Name.Local == "tr":
				var row docxRow
				if err := s.readTableRow(dec, depth+1, &row); err != nil {
					return err
				}
				if len(row.cells) > 0 && !row.gone {
					*rows = append(*rows, row)
				}
			case slices.Contains(aroundRows, v.Name.Local):
				if err := s.readTableRows(dec, depth+1, rows); err != nil {
					return err
				}
			default:
				if err := skipElement(dec); err != nil {
					return err
				}
			}
		case xml.EndElement:
			return nil
		}
	}
}

func (s *docxState) readTableRow(dec *xml.Decoder, depth int, row *docxRow) error {
	if depth > maxXMLDepth {
		return ErrTooLarge
	}
	for {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch {
			case v.Name.Local == "tc":
				cellText, look, err := s.readTableCell(dec, depth+1)
				if err != nil {
					return err
				}
				if err := s.add(row, cellText, look); err != nil {
					return err
				}
			case v.Name.Local == "trPr":
				before := 0
				err := readProperties(dec, func(name, value string) {
					switch name {
					case "gridBefore":
						before, _ = strconv.Atoi(value)
					case "del":
						row.gone = true
					}
				})
				if err != nil {
					return err
				}
				// The row begins further right, below another column.
				if before > 0 {
					if err := s.add(row, "", lookCell{span: before}); err != nil {
						return err
					}
				}
			case slices.Contains(aroundRows, v.Name.Local):
				if err := s.readTableRow(dec, depth+1, row); err != nil {
					return err
				}
			default:
				if err := skipElement(dec); err != nil {
					return err
				}
			}
		case xml.EndElement:
			return nil
		}
	}
}

func (s *docxState) readTableCell(dec *xml.Decoder, depth int) (string, lookCell, error) {
	look := lookCell{span: 1}
	var parts []string
	var looks []lookBlock
	add := func(blocks []docxBlock) {
		for _, b := range blocks {
			if t := strings.TrimSpace(b.text); t != "" {
				parts = append(parts, t)
			}
			looks = append(looks, b.look)
		}
	}
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", look, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "tcPr":
				err := readProperties(dec, func(name, value string) {
					if n, err := strconv.Atoi(value); err == nil && name == "gridSpan" && n > 1 {
						look.span = min(n, maxDOCXTableCols)
					}
				})
				if err != nil {
					return "", look, err
				}
			case "p":
				blocks, err := s.readParagraph(dec, depth+1)
				if err != nil {
					return "", look, err
				}
				add(blocks)
			case "tbl":
				// The text has a table in a cell as lines of it.
				sub, err := s.readTable(dec, depth+1)
				if err != nil {
					return "", look, err
				}
				add([]docxBlock{sub})
			case "sdt", "sdtContent":
				blocks, err := s.readContainerBlocks(dec, depth+1)
				if err != nil {
					return "", look, err
				}
				add(blocks)
			default:
				if err := skipElement(dec); err != nil {
					return "", look, err
				}
			}
		case xml.EndElement:
			// A cell with one line is no paragraph.
			if len(looks) == 1 && strings.HasPrefix(looks[0].html, "<p>") {
				looks[0].html = strings.TrimSuffix(strings.TrimPrefix(looks[0].html, "<p>"), "</p>")
			}
			look.html = htmlOf(looks)
			return strings.Join(parts, "\n"), look, nil
		}
	}
}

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

func xmlAttr(se xml.StartElement, local string) string {
	for _, a := range se.Attr {
		if a.Name.Local == local {
			return a.Value
		}
	}
	return ""
}

// xmlRelID returns the OOXML r:id relationship attribute, distinguishing it from an
// unnamespaced numeric id="..." attribute on the same element (such as <p:sldId id="256" r:id="rId2"/>).
func xmlRelID(se xml.StartElement) string {
	for _, a := range se.Attr {
		if a.Name.Local == "id" && strings.Contains(a.Name.Space, "relationships") {
			return a.Value
		}
	}
	for _, a := range se.Attr {
		if a.Name.Local == "id" && a.Name.Space != "" {
			return a.Value
		}
	}
	return xmlAttr(se, "id")
}

func readCharData(dec *xml.Decoder) (string, error) {
	var b strings.Builder
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.CharData:
			b.Write(v)
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
		}
	}
	return b.String(), nil
}

func skipElement(dec *xml.Decoder) error {
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch tok.(type) {
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
		}
	}
	return nil
}
