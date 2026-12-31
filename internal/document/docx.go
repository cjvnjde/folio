package document

import (
	"bytes"
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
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
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, err
	}
	docPath, err := docxMainPath(z)
	if err != nil {
		return Document{}, err
	}
	docXML, err := z.read(docPath)
	if err != nil {
		if errors.Is(err, errMissingEntry) {
			return Document{}, ErrBroken
		}
		return Document{}, err
	}
	if err := ctx.Err(); err != nil {
		return Document{}, err
	}

	docDir := path.Dir(docPath)
	if docDir == "." {
		docDir = ""
	}
	rels, err := z.readRels(relsPathFor(docPath))
	if err != nil {
		return Document{}, err
	}
	hyperlinks := make(map[string]string)
	stylesPath := resolveRelPath(docDir, "styles.xml")
	numberingPath := resolveRelPath(docDir, "numbering.xml")
	footnotesPath := resolveRelPath(docDir, "footnotes.xml")
	endnotesPath := resolveRelPath(docDir, "endnotes.xml")
	commentsPath := resolveRelPath(docDir, "comments.xml")
	for _, r := range rels {
		switch {
		case strings.HasSuffix(r.Type, "/hyperlink") && strings.EqualFold(r.TargetMode, "External"):
			hyperlinks[r.ID] = r.Target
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
		return Document{}, err
	}
	numbering, err := parseDOCXNumbering(z, numberingPath)
	if err != nil {
		return Document{}, err
	}

	state := &docxState{
		ctx:        ctx,
		styles:     styles,
		numbering:  numbering,
		hyperlinks: hyperlinks,
	}

	bodyBlocks, err := state.parseBlocks(docXML, "body")
	if err != nil {
		return Document{}, err
	}
	var sections []string
	if mainText := joinDOCXBlocks(bodyBlocks); mainText != "" {
		sections = append(sections, mainText)
	}

	if footnotes, err := state.parseNotes(z, footnotesPath, "footnote", ""); err != nil {
		return Document{}, err
	} else if len(footnotes) > 0 {
		sections = append(sections, "## Footnotes\n\n"+strings.Join(footnotes, "\n"))
	}
	if endnotes, err := state.parseNotes(z, endnotesPath, "endnote", "e"); err != nil {
		return Document{}, err
	} else if len(endnotes) > 0 {
		sections = append(sections, "## Endnotes\n\n"+strings.Join(endnotes, "\n"))
	}
	if comments, err := state.parseComments(z, commentsPath); err != nil {
		return Document{}, err
	} else if len(comments) > 0 {
		sections = append(sections, "## Comments\n\n"+strings.Join(comments, "\n"))
	}

	fullText := tidyText(strings.Join(sections, "\n\n"))
	if len(fullText) > textLimit {
		return Document{}, ErrTooLarge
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
	}, nil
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
	emitted    int
	tableCells int
}

type docxBlock struct {
	text   string
	isList bool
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
				if tblBlock.text != "" {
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
	)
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
					inline.above = false
					if err := walkInline(curDepth+1, insideLink); err != nil {
						return err
					}
					inline.above = false
				case "rPr":
					above, err := readRPr(dec)
					if err != nil {
						return err
					}
					inline.above = above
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
				case "tab":
					if err := put("\t"); err != nil {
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
					if err := put(mark); err != nil {
						return err
					}
				case "hyperlink":
					rID := xmlRelID(v)
					href := s.hyperlinks[rID]
					inline.settle()
					before := inline.Len()
					if err := walkInline(curDepth+1, true); err != nil {
						return err
					}
					inline.settle()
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
		case (hasNumPr || numID != "") && numID != "0":
			indent := strings.Repeat("  ", min(max(ilvl, 0), 6))
			marker := "- "
			if lvls, ok := s.numbering[numID]; ok && lvls[ilvl] {
				marker = "1. "
			}
			block.text = indent + marker + text
			block.isList = true
		default:
			block.text = text
		}
		if err := s.addBytes(len(block.text) - len(text) + 2); err != nil {
			return nil, err
		}
		out = append(out, block)
	}
	out = append(out, extras...)
	return out, nil
}

// readRPr tells whether a run stands above the line.
func readRPr(dec *xml.Decoder) (above bool, err error) {
	for depth := 1; depth > 0; {
		tok, err := dec.Token()
		if err != nil {
			return false, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			depth++
			if v.Name.Local == "vertAlign" {
				above = xmlAttr(v, "val") == "superscript"
			}
		case xml.EndElement:
			depth--
		}
	}
	return above, nil
}

func readPPr(dec *xml.Decoder, styleID *string, outlineLvl *int, hasNumPr *bool, numID *string, ilvl *int) error {
	depth := 1
	inNumPr := false
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			depth++
			switch v.Name.Local {
			case "pStyle":
				*styleID = xmlAttr(v, "val")
			case "outlineLvl":
				if n, err := strconv.Atoi(xmlAttr(v, "val")); err == nil && n >= 0 && n <= 5 {
					*outlineLvl = n + 1
				}
			case "numPr":
				*hasNumPr = true
				inNumPr = true
			case "ilvl":
				if inNumPr {
					if n, err := strconv.Atoi(xmlAttr(v, "val")); err == nil {
						*ilvl = n
					}
				}
			case "numId":
				if inNumPr {
					*numID = xmlAttr(v, "val")
				}
			}
		case xml.EndElement:
			depth--
			if v.Name.Local == "numPr" {
				inNumPr = false
			}
		}
	}
	return nil
}

func (s *docxState) readTable(dec *xml.Decoder, depth int) (docxBlock, error) {
	if depth > maxXMLDepth {
		return docxBlock{}, ErrTooLarge
	}
	var rows [][]string
	if err := s.readTableRows(dec, depth, &rows); err != nil {
		return docxBlock{}, err
	}
	// The text of the cells counts already.
	if err := s.addBytes(tableMarks(rows)); err != nil {
		return docxBlock{}, err
	}
	return docxBlock{text: formatMarkdownTable(rows)}, nil
}

// aroundRows are elements that Word puts around rows and cells of a table: those of a form,
// of a list that repeats itself, and what somebody inserted.
var aroundRows = []string{"sdt", "sdtContent", "customXml", "ins"}

func (s *docxState) readTableRows(dec *xml.Decoder, depth int, rows *[][]string) error {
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
				var row []string
				if err := s.readTableRow(dec, depth+1, &row); err != nil {
					return err
				}
				if len(row) > 0 {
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

func (s *docxState) readTableRow(dec *xml.Decoder, depth int, cells *[]string) error {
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
				cellText, span, err := s.readTableCell(dec, depth+1)
				if err != nil {
					return err
				}
				if len(*cells) < maxDOCXTableCols {
					*cells = append(*cells, cellText)
					s.tableCells++
					for i := 1; i < span && len(*cells) < maxDOCXTableCols; i++ {
						*cells = append(*cells, "")
						s.tableCells++
					}
					if s.tableCells > maxDOCXTableCells {
						return ErrTooLarge
					}
				}
			case slices.Contains(aroundRows, v.Name.Local):
				if err := s.readTableRow(dec, depth+1, cells); err != nil {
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

func (s *docxState) readTableCell(dec *xml.Decoder, depth int) (string, int, error) {
	span := 1
	var parts []string
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", 1, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "tcPr":
				d := 1
				for d > 0 {
					t, err := dec.Token()
					if err != nil {
						return "", 1, ErrBroken
					}
					switch tv := t.(type) {
					case xml.StartElement:
						d++
						if tv.Name.Local == "gridSpan" {
							if n, err := strconv.Atoi(xmlAttr(tv, "val")); err == nil && n > 1 {
								span = min(n, maxDOCXTableCols)
							}
						}
					case xml.EndElement:
						d--
					}
				}
			case "p":
				pBlocks, err := s.readParagraph(dec, depth+1)
				if err != nil {
					return "", 1, err
				}
				for _, b := range pBlocks {
					if t := strings.TrimSpace(b.text); t != "" {
						parts = append(parts, t)
					}
				}
			case "tbl":
				// Flatten nested table text cleanly inside cell.
				sub, err := s.readTable(dec, depth+1)
				if err != nil {
					return "", 1, err
				}
				if sub.text != "" {
					parts = append(parts, sub.text)
				}
			case "sdt", "sdtContent":
				sub, err := s.readContainerBlocks(dec, depth+1)
				if err != nil {
					return "", 1, err
				}
				for _, b := range sub {
					if t := strings.TrimSpace(b.text); t != "" {
						parts = append(parts, t)
					}
				}
			default:
				if err := skipElement(dec); err != nil {
					return "", 1, err
				}
			}
		case xml.EndElement:
			return strings.Join(parts, "\n"), span, nil
		}
	}
}

func (s *docxState) parseNotes(z *safeZip, notePath, elemName, prefix string) ([]string, error) {
	data, err := z.read(notePath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	var out []string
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
			line := fmt.Sprintf("[^%s%s]: %s", prefix, id, strings.ReplaceAll(txt, "\n\n", " "))
			out = append(out, line)
		}
	}
}

func (s *docxState) parseComments(z *safeZip, commentsPath string) ([]string, error) {
	data, err := z.read(commentsPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	var out []string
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
		header := "Comment"
		if author != "" && date != "" {
			header = fmt.Sprintf("**%s** (%s)", author, date)
		} else if author != "" {
			header = fmt.Sprintf("**%s**", author)
		}
		out = append(out, fmt.Sprintf("- %s: %s", header, strings.ReplaceAll(txt, "\n\n", " ")))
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
