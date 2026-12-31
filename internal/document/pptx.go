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
	maxPPTXTableCols  = 100
	maxPPTXTableCells = 50_000
)

func parsePPTX(ctx context.Context, data []byte) (Document, error) {
	doc, _, err := readPPTX(ctx, data, false)
	return doc, err
}

// readPPTX reads a presentation, and with look also what its slides look like.
func readPPTX(ctx context.Context, data []byte, look bool) (Document, []Part, error) {
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, nil, err
	}
	slidePaths, err := pptxSlidePaths(z)
	if err != nil {
		return Document{}, nil, err
	}
	if len(slidePaths) == 0 {
		return Document{}, nil, ErrBroken
	}
	var album *album
	if look {
		album = albumOf(z)
	}

	doc := Document{
		Format: FormatPPTX,
		Title:  z.readCoreTitle(),
		Unit:   "slide",
	}

	var parts []Part
	totalBytes := 0
	for i, sp := range slidePaths {
		if err := ctx.Err(); err != nil {
			return Document{}, nil, err
		}
		slideXML, err := z.read(sp)
		if errors.Is(err, errMissingEntry) {
			continue
		}
		if err != nil {
			return Document{}, nil, err
		}
		rels, err := z.readRels(relsPathFor(sp))
		if err != nil {
			return Document{}, nil, err
		}
		slide := pptxSlide{album: album, dir: path.Dir(sp), rels: rels}
		body, err := slide.read(slideXML)
		if err != nil {
			return Document{}, nil, err
		}
		if i == 0 && doc.Title == "" && slide.title != "" {
			doc.Title = cleanTitle(slide.title)
		}

		notes, err := slide.readNotes(z)
		if err != nil {
			return Document{}, nil, err
		}
		if notes != "" {
			if body != "" {
				body += "\n\nSpeaker notes:\n" + notes
			} else {
				body = "Speaker notes:\n" + notes
			}
		}

		text := tidyText(body)
		label := fmt.Sprintf("Slide %d", i+1)
		totalBytes += len(label) + len(text) + 16
		if totalBytes > textLimit {
			return Document{}, nil, ErrTooLarge
		}
		doc.Sections = append(doc.Sections, Section{
			Label: label,
			Name:  cleanTitle(slide.title),
			Text:  text,
		})
		if look {
			part := Part{
				Name:     slide.title,
				HTML:     htmlOf(slide.looks),
				Pictures: slide.pictures,
				Hidden:   slide.hidden,
			}
			if notes != "" {
				part.Notes = "<p>" + strings.ReplaceAll(lookOf(notes, marks{}), "<br><br>", "</p><p>") + "</p>"
			}
			parts = append(parts, part)
		}
	}
	if len(doc.Sections) == 0 {
		return Document{}, nil, ErrBroken
	}
	return doc, parts, nil
}

var numberedSlideRe = regexp.MustCompile(`(?i)^ppt/slides/slide(\d+)\.xml$`)

func pptxSlidePaths(z *safeZip) ([]string, error) {
	presPath := "ppt/presentation.xml"
	rels, err := z.readRels("_rels/.rels")
	if err != nil {
		return nil, err
	}
	for _, r := range rels {
		if strings.HasSuffix(r.Type, "/officeDocument") && r.Target != "" {
			p := resolveRelPath("", r.Target)
			if z.has(p) {
				presPath = p
				break
			}
		}
	}

	var paths []string
	if presXML, err := z.read(presPath); err == nil {
		presDir := path.Dir(presPath)
		if presDir == "." {
			presDir = ""
		}
		presRels, err := z.readRels(relsPathFor(presPath))
		if err != nil {
			return nil, err
		}
		byID := make(map[string]string, len(presRels))
		for _, r := range presRels {
			byID[r.ID] = resolveRelPath(presDir, r.Target)
		}
		dec := xml.NewDecoder(bytes.NewReader(presXML))
		for {
			tok, err := dec.Token()
			if err != nil {
				break
			}
			if se, ok := tok.(xml.StartElement); ok && se.Name.Local == "sldId" {
				if target := byID[xmlRelID(se)]; target != "" && z.has(target) {
					paths = append(paths, target)
				}
			}
		}
	} else if !errors.Is(err, errMissingEntry) {
		return nil, err
	}

	if len(paths) == 0 {
		type numbered struct {
			n    int
			path string
		}
		var found []numbered
		for _, p := range z.names {
			if m := numberedSlideRe.FindStringSubmatch(p); len(m) == 2 {
				n, _ := strconv.Atoi(m[1])
				found = append(found, numbered{n, p})
			}
		}
		slices.SortFunc(found, func(a, b numbered) int { return a.n - b.n })
		for _, f := range found {
			paths = append(paths, f.path)
		}
	}
	return paths, nil
}

var pptxPicture = regexp.MustCompile(`<(?:\w+:)?pic[\s>]`)

// pptxSlide is what is on a slide, or on the page with the notes about it.
type pptxSlide struct {
	isNotes bool
	hidden  bool
	title   string
	blocks  []string
	cells   int

	// For somebody who looks at it.
	album    *album
	dir      string
	rels     []relationship
	looks    []lookBlock
	pictures []Picture
}

func (s *pptxSlide) read(data []byte) (body string, err error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", ErrBroken
		}
		se, ok := tok.(xml.StartElement)
		if ok && se.Name.Local == "sld" {
			show := xmlAttr(se, "show")
			s.hidden = show == "0" || show == "false"
		}
		if ok && se.Name.Local == "spTree" {
			if err := s.readTree(dec, 1); err != nil {
				return "", err
			}
			break
		}
	}
	if len(s.blocks) == 0 && pptxPicture.Match(data) {
		s.blocks = append(s.blocks, "(Only a picture, without text)")
	}
	if s.hidden {
		s.blocks = slices.Insert(s.blocks, 0, "(Hidden slide)")
	}
	return strings.Join(s.blocks, "\n\n"), nil
}

func (s *pptxSlide) readNotes(z *safeZip) (string, error) {
	for _, r := range s.rels {
		if !strings.HasSuffix(r.Type, "/notesSlide") || r.Target == "" {
			continue
		}
		notesPath := resolveRelPath(s.dir, r.Target)
		notesXML, err := z.read(notesPath)
		if errors.Is(err, errMissingEntry) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		dec := xml.NewDecoder(bytes.NewReader(notesXML))
		notes := pptxSlide{isNotes: true}
		for {
			tok, err := dec.Token()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return "", nil
			}
			if se, ok := tok.(xml.StartElement); ok && se.Name.Local == "spTree" {
				if err := notes.readTree(dec, 1); err != nil {
					return "", err
				}
				break
			}
		}
		return tidyText(strings.Join(notes.blocks, "\n\n")), nil
	}
	return "", nil
}

func (s *pptxSlide) readTree(dec *xml.Decoder, depth int) error {
	if depth > maxXMLDepth {
		return ErrTooLarge
	}
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "sp":
				shape, err := s.readShape(dec, depth+1)
				if err != nil {
					return err
				}
				phType, text := shape.kind, shape.text
				if text == "" {
					continue
				}
				if s.isNotes {
					// Skip slide image/number/header/footer placeholders on notes pages.
					switch phType {
					case "sldImg", "sldNum", "hdr", "ftr", "dt":
						continue
					}
					s.blocks = append(s.blocks, text)
					continue
				}
				switch phType {
				case "sldNum", "dt", "ftr", "hdr":
					continue
				case "title", "ctrTitle":
					single := strings.Join(strings.Fields(text), " ")
					if s.title == "" {
						s.title = single
					} else {
						s.looks = append(s.looks, lookBlock{html: "<h2>" + html.EscapeString(single) + "</h2>"})
					}
					s.blocks = append(s.blocks, "# "+single)
				case "subTitle":
					single := strings.Join(strings.Fields(text), " ")
					s.blocks = append(s.blocks, "## "+single)
					s.looks = append(s.looks, lookBlock{html: "<h2>" + html.EscapeString(single) + "</h2>"})
				default:
					s.blocks = append(s.blocks, text)
					s.looks = append(s.looks, shape.looks...)
				}
			case "pic":
				if err := s.readPicture(dec); err != nil {
					return err
				}
			case "grpSp":
				if err := s.readTree(dec, depth+1); err != nil {
					return err
				}
			case "graphicFrame":
				tables, look, err := s.readGraphicFrame(dec, depth+1)
				if err != nil {
					return err
				}
				if tables != "" {
					s.blocks = append(s.blocks, tables)
					s.looks = append(s.looks, look...)
				}
			case "AlternateContent":
				hasChoice := false
			pptxAltLoop:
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
							if err := s.readTree(dec, depth+1); err != nil {
								return err
							}
						case "Fallback":
							if hasChoice {
								if err := skipElement(dec); err != nil {
									return err
								}
							} else if err := s.readTree(dec, depth+1); err != nil {
								return err
							}
						default:
							if err := skipElement(dec); err != nil {
								return err
							}
						}
					case xml.EndElement:
						break pptxAltLoop
					}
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

// readPicture keeps a picture for somebody who looks at the slide. It has no text.
func (s *pptxSlide) readPicture(dec *xml.Decoder) error {
	if s.album == nil {
		return skipElement(dec)
	}
	name, alt := "", ""
	width, height := 0, 0
	for depth := 1; depth > 0; {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			depth++
			switch v.Name.Local {
			case "cNvPr":
				alt = xmlAttr(v, "descr")
			case "blip":
				id := xmlAttr(v, "embed")
				for _, r := range s.rels {
					if r.ID == id && id != "" && !strings.EqualFold(r.TargetMode, "External") {
						name = resolveRelPath(s.dir, r.Target)
					}
				}
			case "ext":
				if cx, err := strconv.Atoi(xmlAttr(v, "cx")); err == nil {
					cy, _ := strconv.Atoi(xmlAttr(v, "cy"))
					width, height = cx/emuPerPixel, cy/emuPerPixel
				}
			}
		case xml.EndElement:
			depth--
		}
	}
	if picture, ok := s.album.picture(name, alt, width, height); ok {
		s.pictures = append(s.pictures, picture)
	} else {
		s.looks = append(s.looks, lookBlock{html: "<p>" + noPicture + "</p>"})
	}
	return nil
}

type pptxShape struct {
	kind  string
	text  string
	looks []lookBlock
}

func (s *pptxSlide) readShape(dec *xml.Decoder, depth int) (shape pptxShape, err error) {
	if depth > maxXMLDepth {
		return shape, ErrTooLarge
	}
	var lines []pptxLine
	for {
		tok, err := dec.Token()
		if err != nil {
			return shape, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "nvSpPr":
				shape.kind, err = readPPTXPlaceholderType(dec)
				if err != nil {
					return shape, err
				}
			case "txBody":
				asBullets := !s.isNotes && shape.kind != "title" && shape.kind != "ctrTitle" && shape.kind != "subTitle"
				more, err := readPPTXTxBody(dec, asBullets, s.album != nil)
				if err != nil {
					return shape, err
				}
				lines = append(lines, more...)
			default:
				if err := skipElement(dec); err != nil {
					return shape, err
				}
			}
		case xml.EndElement:
			shape.text = joinLines(lines)
			// The main text of a slide has points, which only its layout says. A single line is
			// hardly one.
			points := (shape.kind == "body" || shape.kind == mainText) && len(lines) > 1
			for _, line := range lines {
				look := line.look
				if points && !line.plain {
					look.isPoint = true
				}
				if !look.isPoint {
					look.html = "<p>" + look.html + "</p>"
				}
				shape.looks = append(shape.looks, look)
			}
			return shape, nil
		}
	}
}

// mainText is the place for the text of a slide, which has no type in the file.
const mainText = "obj"

func readPPTXPlaceholderType(dec *xml.Decoder) (string, error) {
	phType := ""
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			depth++
			if v.Name.Local == "ph" {
				phType = cmp.Or(xmlAttr(v, "type"), phType, mainText)
			}
		case xml.EndElement:
			depth--
		}
	}
	return phType, nil
}

// pptxLine is a paragraph of a slide.
type pptxLine struct {
	text  string
	look  lookBlock
	plain bool // It says itself that it is no point of a list.
}

func joinLines(lines []pptxLine) string {
	texts := make([]string, len(lines))
	for i, line := range lines {
		texts[i] = line.text
	}
	return strings.Join(texts, "\n")
}

func readPPTXTxBody(dec *xml.Decoder, allowBullets, look bool) ([]pptxLine, error) {
	var out []pptxLine
	for {
		tok, err := dec.Token()
		if err != nil {
			return nil, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "p" {
				line, err := readDrawingMLParagraph(dec, allowBullets, look)
				if err != nil {
					return nil, err
				}
				if line.text != "" {
					out = append(out, line)
				}
			} else {
				if err := skipElement(dec); err != nil {
					return nil, err
				}
			}
		case xml.EndElement:
			return out, nil
		}
	}
}

func readDrawingMLParagraph(dec *xml.Decoder, allowBullets, look bool) (pptxLine, error) {
	lvl := 0
	buNone := false
	buAutoNum := false
	buExplicit := false
	hasChoice := false
	var text lineText
	if look {
		text.look = &bytes.Buffer{}
	}
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return pptxLine{}, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "pPr":
				if n, err := strconv.Atoi(xmlAttr(v, "lvl")); err == nil && n > 0 {
					lvl = min(n, 6)
				}
				depth++
			case "buNone":
				buNone = true
				depth++
			case "buAutoNum":
				buAutoNum = true
				depth++
			case "buChar", "buBlip":
				buExplicit = true
				depth++
			case "t":
				txt, err := readCharData(dec)
				if err != nil {
					return pptxLine{}, err
				}
				text.add(txt)
			case "br":
				text.add("\n")
				if err := skipElement(dec); err != nil {
					return pptxLine{}, err
				}
			case "tab":
				text.add("\t")
				if err := skipElement(dec); err != nil {
					return pptxLine{}, err
				}
			case "r":
				text.format(marks{})
				depth++
			case "endParaRPr", "rPr":
				baseline, _ := strconv.Atoi(strings.TrimSuffix(xmlAttr(v, "baseline"), "%"))
				isOn := func(name string) bool {
					value := xmlAttr(v, name)
					return value != "" && value != "0" && value != "false" && value != "none" && value != "noStrike"
				}
				text.format(marks{
					bold: isOn("b"), italic: isOn("i"), under: isOn("u"), struck: isOn("strike"),
					raised: baseline > 0, lowered: baseline < 0,
				})
				if err := skipElement(dec); err != nil {
					return pptxLine{}, err
				}
			case "oMath":
				formula, err := readFormula(dec)
				if err != nil {
					return pptxLine{}, err
				}
				text.format(marks{})
				text.add(formula)
			case "Choice":
				hasChoice = true
				depth++
			case "Fallback":
				if !hasChoice {
					depth++
				} else if err := skipElement(dec); err != nil {
					return pptxLine{}, err
				}
			default:
				depth++
			}
		case xml.EndElement:
			depth--
		}
	}
	text.settle()
	s := strings.TrimSpace(text.String())
	line := pptxLine{text: s, look: lookBlock{html: text.html(), level: lvl}, plain: buNone}
	if s == "" || !allowBullets {
		return line, nil
	}
	switch {
	case buAutoNum:
		line.text = strings.Repeat("  ", lvl) + "1. " + s
		line.look.isPoint, line.look.ordered = true, true
	case !buNone && (buExplicit || lvl > 0):
		line.text = strings.Repeat("  ", lvl) + "- " + s
		line.look.isPoint = true
	}
	return line, nil
}

// readGraphicFrame reads a table. What else has such a frame, it only names.
func (s *pptxSlide) readGraphicFrame(dec *xml.Decoder, depth int) (string, []lookBlock, error) {
	if depth > maxXMLDepth {
		return "", nil, ErrTooLarge
	}
	var tables []string
	var looks []lookBlock
	other := ""
	d := 1
	for d > 0 {
		tok, err := dec.Token()
		if err != nil {
			return "", nil, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "graphicData" {
				switch uri := xmlAttr(v, "uri"); {
				case strings.HasSuffix(uri, "/diagram"):
					other = "(A diagram, which can't be read)"
				case strings.Contains(uri, "/chart"):
					other = "(A chart, which can't be read)"
				}
			}
			if v.Name.Local == "tbl" {
				table, look, err := s.readTable(dec)
				if err != nil {
					return "", nil, err
				}
				if table != "" {
					tables, looks = append(tables, table), append(looks, lookBlock{html: look})
				}
			} else {
				d++
			}
		case xml.EndElement:
			d--
		}
	}
	if len(tables) == 0 {
		return other, []lookBlock{{html: "<p><em>" + other + "</em></p>"}}, nil
	}
	return strings.Join(tables, "\n\n"), looks, nil
}

func (s *pptxSlide) readTable(dec *xml.Decoder) (text, look string, err error) {
	var rows [][]string
	var looks [][]lookCell
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "tr" {
				var row []string
				var look []lookCell
				for {
					rt, err := dec.Token()
					if err != nil {
						return "", "", ErrBroken
					}
					switch rv := rt.(type) {
					case xml.StartElement:
						if rv.Name.Local == "tc" {
							cell, cellLook, err := readDrawingMLTableCell(dec, s.album != nil)
							if err != nil {
								return "", "", err
							}
							if len(row) < maxPPTXTableCols {
								row, look = append(row, cell), append(look, lookCell{html: cellLook})
								s.cells++
								if s.cells > maxPPTXTableCells {
									return "", "", ErrTooLarge
								}
							}
						} else {
							if err := skipElement(dec); err != nil {
								return "", "", err
							}
						}
					case xml.EndElement:
						goto rowDone
					}
				}
			rowDone:
				if len(row) > 0 {
					rows, looks = append(rows, row), append(looks, look)
				}
			} else {
				if err := skipElement(dec); err != nil {
					return "", "", err
				}
			}
		case xml.EndElement:
			return formatMarkdownTable(rows), tableHTML(looks), nil
		}
	}
}

func readDrawingMLTableCell(dec *xml.Decoder, look bool) (text, html string, err error) {
	var lines []pptxLine
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "txBody" {
				more, err := readPPTXTxBody(dec, false, look)
				if err != nil {
					return "", "", err
				}
				lines = append(lines, more...)
			} else {
				if err := skipElement(dec); err != nil {
					return "", "", err
				}
			}
		case xml.EndElement:
			looks := make([]string, len(lines))
			for i, line := range lines {
				looks[i] = line.look.html
			}
			return joinLines(lines), strings.Join(looks, "<br>"), nil
		}
	}
}
