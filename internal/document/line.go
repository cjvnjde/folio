package document

import (
	"bytes"
	"encoding/xml"
	"errors"

	"folio/internal/markup"
)

// lineText is the text of a paragraph. A number above the line gets a sign, as in web pages:
// 10^9 is not 109.
type lineText struct {
	bytes.Buffer
	above bool // What comes now stands above the line.
	start int  // where that began, counted from 1
}

func (t *lineText) add(text string) {
	if !t.above {
		t.settle()
	} else if t.start == 0 && text != "" {
		t.start = t.Len() + 1
	}
	t.WriteString(text)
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
