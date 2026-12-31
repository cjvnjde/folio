package document

import (
	"bytes"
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
	maxPPTXTableCols  = 100
	maxPPTXTableCells = 50_000
)

func parsePPTX(ctx context.Context, data []byte) (Document, error) {
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, err
	}
	slidePaths, err := pptxSlidePaths(z)
	if err != nil {
		return Document{}, err
	}
	if len(slidePaths) == 0 {
		return Document{}, ErrBroken
	}

	doc := Document{
		Format: FormatPPTX,
		Title:  z.readCoreTitle(),
		Unit:   "slide",
	}

	totalBytes := 0
	for i, sp := range slidePaths {
		if err := ctx.Err(); err != nil {
			return Document{}, err
		}
		slideXML, err := z.read(sp)
		if errors.Is(err, errMissingEntry) {
			continue
		}
		if err != nil {
			return Document{}, err
		}
		slideTitle, body, err := parsePPTXSlide(slideXML)
		if err != nil {
			return Document{}, err
		}
		if i == 0 && doc.Title == "" && slideTitle != "" {
			doc.Title = cleanTitle(slideTitle)
		}

		notes, err := parsePPTXNotesForSlide(z, sp)
		if err != nil {
			return Document{}, err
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
			return Document{}, ErrTooLarge
		}
		doc.Sections = append(doc.Sections, Section{
			Label: label,
			Name:  cleanTitle(slideTitle),
			Text:  text,
		})
	}
	if len(doc.Sections) == 0 {
		return Document{}, ErrBroken
	}
	return doc, nil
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

func parsePPTXSlide(data []byte) (title, body string, err error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var blocks []string
	cells := 0
	hidden := false
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", "", ErrBroken
		}
		se, ok := tok.(xml.StartElement)
		if ok && se.Name.Local == "sld" {
			show := xmlAttr(se, "show")
			hidden = show == "0" || show == "false"
		}
		if ok && se.Name.Local == "spTree" {
			if err := readPPTXTree(dec, 1, false, &title, &blocks, &cells); err != nil {
				return "", "", err
			}
			break
		}
	}
	if len(blocks) == 0 && pptxPicture.Match(data) {
		blocks = append(blocks, "(Only a picture, without text)")
	}
	if hidden {
		blocks = slices.Insert(blocks, 0, "(Hidden slide)")
	}
	return title, strings.Join(blocks, "\n\n"), nil
}

func parsePPTXNotesForSlide(z *safeZip, slidePath string) (string, error) {
	slideDir := path.Dir(slidePath)
	rels, err := z.readRels(relsPathFor(slidePath))
	if err != nil {
		return "", err
	}
	for _, r := range rels {
		if !strings.HasSuffix(r.Type, "/notesSlide") || r.Target == "" {
			continue
		}
		notesPath := resolveRelPath(slideDir, r.Target)
		notesXML, err := z.read(notesPath)
		if errors.Is(err, errMissingEntry) {
			return "", nil
		}
		if err != nil {
			return "", err
		}
		dec := xml.NewDecoder(bytes.NewReader(notesXML))
		var blocks []string
		var unusedTitle string
		cells := 0
		for {
			tok, err := dec.Token()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				return "", nil
			}
			if se, ok := tok.(xml.StartElement); ok && se.Name.Local == "spTree" {
				if err := readPPTXTree(dec, 1, true, &unusedTitle, &blocks, &cells); err != nil {
					return "", err
				}
				break
			}
		}
		return tidyText(strings.Join(blocks, "\n\n")), nil
	}
	return "", nil
}

func readPPTXTree(dec *xml.Decoder, depth int, isNotes bool, title *string, blocks *[]string, cells *int) error {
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
				phType, text, err := readPPTXShape(dec, depth+1, isNotes)
				if err != nil {
					return err
				}
				if text == "" {
					continue
				}
				if isNotes {
					// Skip slide image/number/header/footer placeholders on notes pages.
					switch phType {
					case "sldImg", "sldNum", "hdr", "ftr", "dt":
						continue
					}
					*blocks = append(*blocks, text)
					continue
				}
				switch phType {
				case "sldNum", "dt", "ftr", "hdr":
					continue
				case "title", "ctrTitle":
					single := strings.Join(strings.Fields(text), " ")
					if *title == "" {
						*title = single
					}
					*blocks = append(*blocks, "# "+single)
				case "subTitle":
					single := strings.Join(strings.Fields(text), " ")
					*blocks = append(*blocks, "## "+single)
				default:
					*blocks = append(*blocks, text)
				}
			case "grpSp":
				if err := readPPTXTree(dec, depth+1, isNotes, title, blocks, cells); err != nil {
					return err
				}
			case "graphicFrame":
				tblMD, err := readPPTXGraphicFrame(dec, depth+1, cells)
				if err != nil {
					return err
				}
				if tblMD != "" {
					*blocks = append(*blocks, tblMD)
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
							if err := readPPTXTree(dec, depth+1, isNotes, title, blocks, cells); err != nil {
								return err
							}
						case "Fallback":
							if hasChoice {
								if err := skipElement(dec); err != nil {
									return err
								}
							} else if err := readPPTXTree(dec, depth+1, isNotes, title, blocks, cells); err != nil {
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

func readPPTXShape(dec *xml.Decoder, depth int, isNotes bool) (phType, text string, err error) {
	if depth > maxXMLDepth {
		return "", "", ErrTooLarge
	}
	var paras []string
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "nvSpPr":
				phType, err = readPPTXPlaceholderType(dec)
				if err != nil {
					return "", "", err
				}
			case "txBody":
				asBullets := !isNotes && phType != "title" && phType != "ctrTitle" && phType != "subTitle"
				ps, err := readPPTXTxBody(dec, asBullets)
				if err != nil {
					return "", "", err
				}
				paras = append(paras, ps...)
			default:
				if err := skipElement(dec); err != nil {
					return "", "", err
				}
			}
		case xml.EndElement:
			return phType, strings.Join(paras, "\n"), nil
		}
	}
}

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
				if t := xmlAttr(v, "type"); t != "" {
					phType = t
				}
			}
		case xml.EndElement:
			depth--
		}
	}
	return phType, nil
}

func readPPTXTxBody(dec *xml.Decoder, allowBullets bool) ([]string, error) {
	var out []string
	for {
		tok, err := dec.Token()
		if err != nil {
			return nil, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "p" {
				line, err := readDrawingMLParagraph(dec, allowBullets)
				if err != nil {
					return nil, err
				}
				if line != "" {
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

func readDrawingMLParagraph(dec *xml.Decoder, allowBullets bool) (string, error) {
	lvl := 0
	buNone := false
	buAutoNum := false
	buExplicit := false
	hasChoice := false
	var text lineText
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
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
					return "", err
				}
				text.add(txt)
			case "br":
				text.add("\n")
				if err := skipElement(dec); err != nil {
					return "", err
				}
			case "tab":
				text.add("\t")
				if err := skipElement(dec); err != nil {
					return "", err
				}
			case "r":
				text.above = false
				depth++
			case "endParaRPr", "rPr":
				baseline, _ := strconv.Atoi(strings.TrimSuffix(xmlAttr(v, "baseline"), "%"))
				text.above = baseline > 0
				if err := skipElement(dec); err != nil {
					return "", err
				}
			case "oMath":
				formula, err := readFormula(dec)
				if err != nil {
					return "", err
				}
				text.above = false
				text.add(formula)
			case "Choice":
				hasChoice = true
				depth++
			case "Fallback":
				if !hasChoice {
					depth++
				} else if err := skipElement(dec); err != nil {
					return "", err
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
	if s == "" {
		return "", nil
	}
	if !allowBullets {
		return s, nil
	}
	switch {
	case buAutoNum:
		return strings.Repeat("  ", lvl) + "1. " + s, nil
	case !buNone && (buExplicit || lvl > 0):
		return strings.Repeat("  ", lvl) + "- " + s, nil
	default:
		return s, nil
	}
}

func readPPTXGraphicFrame(dec *xml.Decoder, depth int, cells *int) (string, error) {
	if depth > maxXMLDepth {
		return "", ErrTooLarge
	}
	var tables []string
	other := ""
	d := 1
	for d > 0 {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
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
				md, err := readDrawingMLTable(dec, cells)
				if err != nil {
					return "", err
				}
				if md != "" {
					tables = append(tables, md)
				}
			} else {
				d++
			}
		case xml.EndElement:
			d--
		}
	}
	if len(tables) == 0 {
		return other, nil
	}
	return strings.Join(tables, "\n\n"), nil
}

func readDrawingMLTable(dec *xml.Decoder, cellCount *int) (string, error) {
	var rows [][]string
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "tr" {
				var row []string
				for {
					rt, err := dec.Token()
					if err != nil {
						return "", ErrBroken
					}
					switch rv := rt.(type) {
					case xml.StartElement:
						if rv.Name.Local == "tc" {
							cell, err := readDrawingMLTableCell(dec)
							if err != nil {
								return "", err
							}
							if len(row) < maxPPTXTableCols {
								row = append(row, cell)
								*cellCount++
								if *cellCount > maxPPTXTableCells {
									return "", ErrTooLarge
								}
							}
						} else {
							if err := skipElement(dec); err != nil {
								return "", err
							}
						}
					case xml.EndElement:
						goto rowDone
					}
				}
			rowDone:
				if len(row) > 0 {
					rows = append(rows, row)
				}
			} else {
				if err := skipElement(dec); err != nil {
					return "", err
				}
			}
		case xml.EndElement:
			return formatMarkdownTable(rows), nil
		}
	}
}

func readDrawingMLTableCell(dec *xml.Decoder) (string, error) {
	var paras []string
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local == "txBody" {
				ps, err := readPPTXTxBody(dec, false)
				if err != nil {
					return "", err
				}
				paras = append(paras, ps...)
			} else {
				if err := skipElement(dec); err != nil {
					return "", err
				}
			}
		case xml.EndElement:
			return strings.Join(paras, "\n"), nil
		}
	}
}
