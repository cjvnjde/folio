package tools

import (
	"encoding/xml"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

// mathML is a formula, or a part of one.
type mathML struct {
	name, text string
	parts      []mathML
	// Around and between the parts of an mfenced, which has these signs as attributes.
	open, close string
	separators  []rune
}

// newMathML starts an element. attr looks up one of its attributes.
func newMathML(name string, attr func(string) (string, bool)) mathML {
	m := mathML{name: name}
	if name != "mfenced" {
		return m
	}
	or := func(name, usual string) string {
		if value, ok := attr(name); ok {
			return strings.Join(strings.Fields(value), "")
		}
		return usual
	}
	m.open, m.close, m.separators = or("open", "("), or("close", ")"), []rune(or("separators", ","))
	return m
}

// line writes a formula in one line. What stands above or below, or in a fraction, needs
// a sign for it: h²/8 must not become h28.
func (m mathML) line() string {
	part := func(i int) string {
		if i >= len(m.parts) {
			return ""
		}
		return m.parts[i].line()
	}
	// More than one sign belongs together.
	group := func(i int, before, after string) string {
		text := part(i)
		if utf8.RuneCountInString(text) < 2 {
			return text
		}
		return before + text + after
	}
	switch m.name {
	case "annotation", "annotation-xml", "mphantom", "mspace":
		return ""
	case "mfrac":
		return group(0, "(", ")") + "/" + group(1, "(", ")")
	case "msqrt":
		return "√(" + m.all("") + ")"
	case "mroot":
		return "root" + group(1, "{", "}") + "(" + part(0) + ")"
	case "msub", "munder":
		return part(0) + "_" + group(1, "{", "}")
	case "mover":
		if len(m.parts) == 2 && m.parts[1].name == "mo" {
			return part(0) + part(1) // a line, an arrow or a hat over it
		}
		fallthrough
	case "msup":
		return part(0) + "^" + group(1, "{", "}")
	case "msubsup", "munderover":
		return part(0) + "_" + group(1, "{", "}") + "^" + group(2, "{", "}")
	case "mmultiscripts":
		// Pairs of what is below and above: first those after it, then those before it.
		var before, after string
		side := &after
		for i := 1; i < len(m.parts); i += 2 {
			if m.parts[i].name == "mprescripts" {
				side = &before
				i++
			}
			for at, sign := range []string{"_", "^"} {
				if text := group(i+at, "{", "}"); text != "" {
					*side += sign + text
				}
			}
		}
		return before + part(0) + after
	case "mfenced":
		text := m.open
		for i := range m.parts {
			// The last sign is for all that follow, too.
			if n := len(m.separators); i > 0 && n > 0 {
				text += string(m.separators[min(i, n)-1])
			}
			text += part(i)
		}
		return text + m.close
	case "mtable":
		return m.all("; ")
	case "mtr":
		return m.all(", ")
	}
	return m.all("")
}

func (m mathML) all(between string) string {
	if len(m.parts) == 0 {
		return strings.Join(strings.Fields(m.text), " ")
	}
	var parts []string
	for _, one := range m.parts {
		if text := one.line(); text != "" {
			parts = append(parts, text)
		}
	}
	return strings.Join(parts, between)
}

// UnmarshalXML reads the formula of a journal's article.
func (m *mathML) UnmarshalXML(in *xml.Decoder, start xml.StartElement) error {
	*m = newMathML(start.Name.Local, func(name string) (string, bool) {
		for _, a := range start.Attr {
			if a.Name.Local == name {
				return a.Value, true
			}
		}
		return "", false
	})
	for {
		token, err := in.Token()
		if err != nil {
			return err
		}
		switch t := token.(type) {
		case xml.StartElement:
			var part mathML
			if err := part.UnmarshalXML(in, t); err != nil {
				return err
			}
			m.parts = append(m.parts, part)
		case xml.CharData:
			m.text += string(t)
		case xml.EndElement:
			return nil
		}
	}
}

// formulaOf is the formula in a page: as TeX if the page has that too, which says more.
func formulaOf(n *html.Node) string {
	for inside := range n.Descendants() {
		if inside.Data == "annotation" && attribute(inside, "encoding") == "application/x-tex" && inside.FirstChild != nil {
			if tex := strings.TrimSpace(inside.FirstChild.Data); tex != "" {
				return "$" + tex + "$"
			}
		}
	}
	if tex := strings.TrimSpace(attribute(n, "alttext")); tex != "" {
		return "$" + tex + "$"
	}
	return partsOf(n).line()
}

func partsOf(n *html.Node) mathML {
	m := newMathML(n.Data, func(name string) (string, bool) { return attribute(n, name), hasAttribute(n, name) })
	for inside := range n.ChildNodes() {
		switch inside.Type {
		case html.ElementNode:
			m.parts = append(m.parts, partsOf(inside))
		case html.TextNode:
			m.text += inside.Data
		}
	}
	return m
}
