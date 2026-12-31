package document_test

import (
	"fmt"
	"strings"
	"testing"

	"folio/internal/document"
)

// sheetText is what the first sheet of a workbook with these rows says.
func sheetText(t *testing.T, parts map[string]string, options document.XLSXOptions, rows string) string {
	t.Helper()
	doc, err := document.ReadXLSX(t.Context(), xlsxOf(parts, rows), options)
	if err != nil {
		t.Fatal(err)
	}
	return doc.Sections[0].Text
}

func TestNumbersOfASheetKeepTheirDigits(t *testing.T) {
	for raw, want := range map[string]string{
		"12345678901.25":      "12345678901.25",
		"1735689600.123":      "1735689600.123",
		"123456789012.34":     "123456789012.34",
		"0.30000000000000004": "0.3",
		"1234567.891234":      "1234567.891234",
		"1.5E+10":             "15000000000",
		"42":                  "42",
	} {
		if text := sheetText(t, nil, document.XLSXOptions{}, `<row><c><v>`+raw+`</v></c></row>`); !strings.Contains(text, "| "+want+" |") {
			t.Errorf("%s: %s", raw, text)
		}
	}
}

func TestTimesOfASheet(t *testing.T) {
	for _, tc := range []struct{ format, value, want string }{
		{"[h]:mm:ss", "1.5", "36:00:00"},
		{"[hh]:mm", "1.5", "36:00:00"},
		{"[Red][h]:mm", "-0.25", "-6:00:00"},
		{"[mm]:ss", "1.5", "2160:00"},
		{"[ss].0", "0.001", "86"},
		{"[$-409]h:mm AM/PM", "0.75", "18:00:00"},
		{"mm:ss", "0.01", "00:14:24"},
		{"mmmm", "45292", "2024-01-01"},
		{"[$-409]mmm\\-yy", "45292", "2024-01-01"},
		{`#,##0.0&quot; m&quot;`, "45292", "45292"},
		{"[Magenta]0.00", "1.5", "1.5"},
	} {
		styles := map[string]string{"xl/styles.xml": fmt.Sprintf(`<styleSheet %s><numFmts><numFmt numFmtId="164" formatCode="%s"/></numFmts><cellXfs><xf numFmtId="164"/><xf numFmtId="46"/></cellXfs></styleSheet>`, sheetNS, tc.format)}
		if text := sheetText(t, styles, document.XLSXOptions{}, `<row><c s="0"><v>`+tc.value+`</v></c><c s="1"><v>1.5</v></c></row>`); !strings.Contains(text, "| "+tc.want+" | 36:00:00 |") {
			t.Errorf("%s of %s: %s", tc.format, tc.value, text)
		}
	}
}

// Excel writes a formula that somebody filled down only once.
func TestCellsShareAFormula(t *testing.T) {
	first := func(ref, id, formula string) string {
		return `<c r="` + ref + `"><f t="shared" ref="B1:C9" si="` + id + `">` + formula + `</f><v>2</v></c>`
	}
	other := func(ref, id string) string { return `<c r="` + ref + `"><f t="shared" si="` + id + `"/><v>4</v></c>` }
	rows := `<row r="1">` + first("B1", "0", "A1*2") + `</row>` +
		`<row r="2">` + other("B2", "0") + other("C2", "0") + `</row>` +
		`<row r="5">` + other("B5", "0") + first("D5", "1", "SUM($A$1:A5)+LOG10(A$5)&amp;&quot;A5&quot;+&apos;A5 b&apos;!$C7+Q1!A5+Sales[Q1]+Year2024+SUM(D:D,$E:E,5:$9,A1:INDEX(B:B,1.5),S!A1:S!B2)") + `</row>` +
		`<row r="7">` + other("E7", "1") + other("C7", "7") + `</row>`
	got := sheetText(t, nil, document.XLSXOptions{Formulas: true}, rows)
	for _, want := range []string{"| 2 (=A1*2) |", "| 4 (=A2*2) | 4 (=B2*2) |", "| 4 (=A5*2) |", "| 4 | ",
		`| 4 (=SUM($A$1:B7)+LOG10(B$5)&"A5"+'A5 b'!$C9+Q1!B7+Sales[Q1]+Year2024+SUM(E:E,$E:F,7:$9,B3:INDEX(C:C,1.5),S!B3:S!C4)) |`} {
		if !strings.Contains(got, want) {
			t.Errorf("no %s in\n%s", want, got)
		}
	}
	// The first cell can be outside of what somebody asks for.
	if got := sheetText(t, nil, document.XLSXOptions{Formulas: true, Range: "C2:C9"}, rows); !strings.Contains(got, "| 4 (=B2*2) |") || strings.Contains(got, "A1") {
		t.Error(got)
	}
	if got := sheetText(t, nil, document.XLSXOptions{}, rows); strings.Contains(got, "=") {
		t.Error(got)
	}
}
