package document

// What the packages of Word, Excel and PowerPoint have in common.

import (
	"bytes"
	"encoding/xml"
	"errors"
	"path"
	"strings"
)

// relationship is one entry from an OOXML .rels file.
type relationship struct {
	ID         string
	Type       string
	Target     string
	TargetMode string
}

// readRels parses an OOXML relationships file (.rels), returning empty slice if absent.
func (z *safeZip) readRels(relsPath string) ([]relationship, error) {
	data, err := z.read(relsPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var parsed struct {
		Rels []struct {
			ID         string `xml:"Id,attr"`
			Type       string `xml:"Type,attr"`
			Target     string `xml:"Target,attr"`
			TargetMode string `xml:"TargetMode,attr"`
		} `xml:"Relationship"`
	}
	if err := xml.Unmarshal(data, &parsed); err != nil {
		return nil, nil
	}
	out := make([]relationship, 0, len(parsed.Rels))
	for _, r := range parsed.Rels {
		out = append(out, relationship{
			ID:         r.ID,
			Type:       r.Type,
			Target:     r.Target,
			TargetMode: r.TargetMode,
		})
	}
	return out, nil
}

// relsPathFor returns the OOXML relationships path for a part, e.g.
// "word/document.xml" -> "word/_rels/document.xml.rels".
func relsPathFor(partPath string) string {
	dir := path.Dir(partPath)
	base := path.Base(partPath)
	if dir == "." || dir == "" {
		return "_rels/" + base + ".rels"
	}
	return dir + "/_rels/" + base + ".rels"
}

// mainPart is the file with the document itself. Few programs have it at another place than usual.
func (z *safeZip) mainPart(usual string) (string, error) {
	rels, err := z.readRels("_rels/.rels")
	if err != nil {
		return "", err
	}
	for _, r := range rels {
		if strings.HasSuffix(r.Type, "/officeDocument") && r.Target != "" {
			if p := resolveRelPath("", r.Target); z.has(p) {
				return p, nil
			}
		}
	}
	return usual, nil
}

// readCoreTitle reads <dc:title> from docProps/core.xml if present.
func (z *safeZip) readCoreTitle() string {
	data, err := z.read("docProps/core.xml")
	if err != nil {
		return ""
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if err != nil {
			return ""
		}
		if se, ok := tok.(xml.StartElement); ok && se.Name.Local == "title" {
			var title string
			if dec.DecodeElement(&title, &se) == nil {
				return cleanTitle(title)
			}
			return ""
		}
	}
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

// readAlternate reads something that a file has in more than one form: a Choice for newer programs
// and a Fallback for the others. It calls read inside the Choice, or else inside the Fallback, but
// never for both, as that would give the same text twice.
func readAlternate(dec *xml.Decoder, read func() error) error {
	hasChoice := false
	for {
		tok, err := dec.Token()
		if err != nil {
			return ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch {
			case v.Name.Local == "Choice":
				hasChoice = true
				err = read()
			case v.Name.Local == "Fallback" && !hasChoice:
				err = read()
			default:
				err = skipElement(dec)
			}
			if err != nil {
				return err
			}
		case xml.EndElement:
			return nil
		}
	}
}
