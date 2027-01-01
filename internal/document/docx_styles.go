package document

import (
	"bytes"
	"cmp"
	"encoding/xml"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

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
