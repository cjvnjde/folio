package document

import (
	"bytes"
	"cmp"
	"encoding/xml"
	"fmt"
	"html"
	"strconv"
	"strings"
)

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
