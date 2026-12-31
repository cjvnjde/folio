package markup

import (
	"encoding/xml"
	"errors"
	"slices"
	"strings"
)

// ErrTooLarge is a formula with far more parts or letters than one can have.
var ErrTooLarge = errors.New("the formula is too large")

const maxFormula, maxFormulaDeep = 100_000, 200

// ReadOffice reads a formula of Word or PowerPoint, which have a format of their own (OMML),
// from the start of its element to the end.
func ReadOffice(in *xml.Decoder) (MathML, error) {
	left := maxFormula
	part, err := readOffice(in, "oMath", &left, maxFormulaDeep)
	return part.formula, err
}

// officePart is an element of such a formula. What it consists of has names there and no
// order, and its signs are values of its properties.
type officePart struct {
	name    string
	formula MathML
}

func readOffice(in *xml.Decoder, name string, left *int, deep int) (officePart, error) {
	var (
		text  strings.Builder
		parts []officePart
		signs = map[string]string{}
	)
	if *left--; *left < 0 || deep < 0 {
		return officePart{}, ErrTooLarge
	}
	for {
		token, err := in.Token()
		if err != nil {
			return officePart{}, err
		}
		switch t := token.(type) {
		case xml.StartElement:
			switch inside := t.Name.Local; {
			case inside == "del", inside == "moveFrom":
				if err := in.Skip(); err != nil {
					return officePart{}, err
				}
			case strings.HasSuffix(inside, "Pr"):
				if err := readSigns(in, signs); err != nil {
					return officePart{}, err
				}
			default:
				part, err := readOffice(in, inside, left, deep-1)
				if err != nil {
					return officePart{}, err
				}
				parts = append(parts, part)
			}
		case xml.CharData:
			if name == "t" {
				if *left -= len(t); *left < 0 {
					return officePart{}, ErrTooLarge
				}
				text.Write(t)
			}
		case xml.EndElement:
			return officePart{name, formulaOfOffice(name, text.String(), parts, signs)}, nil
		}
	}
}

// readSigns reads the values of the properties up to the end of their element.
func readSigns(in *xml.Decoder, signs map[string]string) error {
	for open := 1; open > 0; {
		token, err := in.Token()
		if err != nil {
			return err
		}
		switch t := token.(type) {
		case xml.StartElement:
			open++
			if name := t.Name.Local; name == "chr" || name == "begChr" || name == "endChr" || name == "sepChr" || name == "pos" {
				signs[name] = "" // There is none where it has no value.
				for _, a := range t.Attr {
					if a.Name.Local == "val" {
						signs[name] = a.Value
					}
				}
			}
		case xml.EndElement:
			open--
		}
	}
	return nil
}

func formulaOfOffice(name, text string, parts []officePart, signs map[string]string) MathML {
	part := func(name string) MathML {
		for _, p := range parts {
			if p.name == name {
				return p.formula
			}
		}
		return MathML{}
	}
	sign := func(name, usual string) MathML {
		if value, ok := signs[name]; ok {
			usual = value
		}
		return MathML{name: "mo", text: usual}
	}
	// Only the parts that have something in them.
	with := func(base MathML, names ...string) MathML {
		below, above := part(names[0]), part(names[1])
		switch {
		case below.empty() && above.empty():
			return base
		case above.empty():
			return MathML{name: "msub", parts: []MathML{base, below}}
		case below.empty():
			return MathML{name: "msup", parts: []MathML{base, above}}
		}
		return MathML{name: "msubsup", parts: []MathML{base, below, above}}
	}
	all := func(as string) MathML {
		m := MathML{name: as, text: text}
		for _, p := range parts {
			m.parts = append(m.parts, p.formula)
		}
		return m
	}
	switch name {
	case "f":
		return MathML{name: "mfrac", parts: []MathML{part("num"), part("den")}}
	case "sSup", "sSub", "sSubSup":
		return with(part("e"), "sub", "sup")
	case "sPre":
		return MathML{name: "mmultiscripts", parts: []MathML{part("e"), {name: "mprescripts"}, part("sub"), part("sup")}}
	case "limLow":
		return with(part("e"), "lim", "")
	case "limUpp":
		return with(part("e"), "", "lim")
	case "rad":
		if degree := part("deg"); !degree.empty() {
			return MathML{name: "mroot", parts: []MathML{part("e"), degree}}
		}
		return MathML{name: "msqrt", parts: []MathML{part("e")}}
	case "nary":
		return MathML{name: "apply", parts: []MathML{with(sign("chr", "∫"), "sub", "sup"), part("e")}}
	case "func":
		return MathML{name: "apply", parts: []MathML{part("fName"), part("e")}}
	case "acc":
		return MathML{name: "mover", parts: []MathML{part("e"), sign("chr", "\u0302")}}
	case "bar":
		line := MathML{name: "mo", text: "\u0332"}
		if signs["pos"] == "top" {
			line.text = "\u0305"
		}
		return MathML{name: "mover", parts: []MathML{part("e"), line}}
	case "d":
		m := all("mfenced")
		m.open, m.close, m.separators = sign("begChr", "(").text, sign("endChr", ")").text, []rune(sign("sepChr", "|").text)
		return m
	case "m", "eqArr":
		return all("mtable")
	case "mr":
		return all("mtr")
	}
	return all("mrow")
}

func (m MathML) empty() bool {
	return strings.TrimSpace(m.text) == "" && !slices.ContainsFunc(m.parts, func(part MathML) bool { return !part.empty() })
}
