package document

import (
	"bytes"
	"encoding/xml"
	"errors"
	"strings"

	"folio/internal/markup"
)

// lineText is the text of a paragraph. A number above the line gets a sign, as in web pages:
// 10^9 is not 109.
type lineText struct {
	bytes.Buffer
	above bool // What comes now stands above the line.
	start int  // where that began, counted from 1

	// look is the same line as HTML, if somebody wants to look at it.
	look     *bytes.Buffer
	marks    marks
	pictures int
}

// format says how the text looks that comes now.
func (t *lineText) format(m marks) { t.marks, t.above = m, m.raised }

func (t *lineText) add(text string) {
	t.addAs(text, "")
}

// addAs adds a text that looks different, such as the sign for a footnote.
func (t *lineText) addAs(text, look string) {
	if t.look != nil {
		if look == "" {
			look = lookOf(text, t.marks)
		}
		t.look.WriteString(look)
	}
	if !t.above {
		t.settle()
	} else if t.start == 0 && text != "" {
		t.start = t.Len() + 1
	}
	t.WriteString(text)
}

// addPicture adds what has no text.
func (t *lineText) addPicture(look string) {
	t.look.WriteString(look)
	t.pictures++
}

// sameMarks are the ends of a mark where it begins again. A word can have many pieces.
var sameMarks = strings.NewReplacer("</strong><strong>", "", "</em><em>", "", "</u><u>", "", "</s><s>", "", "</sup><sup>", "", "</sub><sub>", "")

// html is the line to look at.
func (t *lineText) html() string {
	if t.look == nil {
		return ""
	}
	look := t.look.String()
	// A mark inside another one meets its like only after that one has.
	for range 3 {
		look = sameMarks.Replace(look)
	}
	return strings.TrimSpace(look)
}

// settle ends what stands above the line.
func (t *lineText) settle() {
	if t.start == 0 {
		return
	}
	at := t.start - 1
	t.start = 0
	above := string(t.Bytes()[at:])
	if markup.IsRaised(string(t.Bytes()[max(0, at-1):at]), above) {
		t.Truncate(at)
		t.WriteString("^" + above)
	}
}

// readFormula reads a formula of Word or PowerPoint as one line.
func readFormula(dec *xml.Decoder) (string, error) {
	formula, err := markup.ReadOffice(dec)
	if errors.Is(err, markup.ErrTooLarge) {
		return "", ErrTooLarge
	}
	if err != nil {
		return "", ErrBroken
	}
	return formula.Line(), nil
}
