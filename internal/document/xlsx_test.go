package document_test

import (
	"fmt"
	"html"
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

func TestTheRowsOfASheetCanBeCounted(t *testing.T) {
	cell := func(ref, text string) string {
		return `<c r="` + ref + `" t="inlineStr"><is><t>` + text + `</t></is></c>`
	}
	rows := `<row r="2">` + cell("B2", "Name") + cell("C2", "Score") + `</row><row r="3">` + cell("B3", "Ada") + `</row><row r="4"/><row r="5">` + cell("B5", "Bob") + `</row><row r="9">` + cell("C9", "7") + `</row>`
	if got, want := sheetText(t, nil, document.XLSXOptions{}, rows), "(4 rows × 2 cols, B2:C9)\n\n| Name | Score |\n| --- | --- |\n| Ada |  |\n| (row 4 is empty) |  |\n| Bob |  |\n| (rows 6 to 8 are empty) |  |\n|  | 7 |"; got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
	// Formulas name cells, so the table does so too.
	if got, want := sheetText(t, nil, document.XLSXOptions{Formulas: true}, rows), "(4 rows × 2 cols, B2:C9)\n\n| | B | C |\n| --- | --- | --- |\n| 2 | Name | Score |\n| 3 | Ada |  |\n| 5 | Bob |  |\n| 9 |  | 7 |"; got != want {
		t.Errorf("got\n%s\nwant\n%s", got, want)
	}
}

func TestAHiddenSheetSaysSo(t *testing.T) {
	workbook := map[string]string{"xl/workbook.xml": `<workbook ` + sheetNS + `><sheets><sheet name="Data" sheetId="1"/><sheet name="Notes" sheetId="2" state="veryHidden"/></sheets></workbook>`}
	doc, err := document.NewReader().Read(t.Context(), "a.xlsx", xlsxOf(workbook, `<row><c><v>1</v></c></row>`, `<row><c><v>2</v></c></row>`))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(doc.Sections[0].Text, "hidden") || !strings.HasPrefix(doc.Sections[1].Text, "(hidden sheet, 1 rows") {
		t.Errorf("%q", doc.Sections)
	}
}

func TestEscapedSignsOfASheet(t *testing.T) {
	parts := map[string]string{"xl/sharedStrings.xml": `<sst ` + sheetNS + `><si><t>Line one_x000D_&#10;Line two</t></si><si><t>a_x005F_x000D_b_xD83D_</t></si></sst>`}
	got := sheetText(t, parts, document.XLSXOptions{}, `<row><c t="s"><v>0</v></c><c t="s"><v>1</v></c><c t="str"><f>A1</f><v>one_x0009_two</v></c></row>`)
	if want := "| Line one<br>Line two | a_x000D_b_xD83D_ | one\ttwo |"; !strings.Contains(got, want) {
		t.Errorf("got %q, want %q", got, want)
	}
}

// formatted is what a cell with a format shows. Without a code, the format is the built-in one
// with this number.
func formatted(t *testing.T, id int, code, value string) string {
	t.Helper()
	styles := fmt.Sprintf(`<styleSheet %s><numFmts>`, sheetNS)
	if code != "" {
		styles += fmt.Sprintf(`<numFmt numFmtId="%d" formatCode="%s"/>`, id, html.EscapeString(code))
	}
	styles += fmt.Sprintf(`</numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="%d"/></cellXfs></styleSheet>`, id)
	view, err := document.Look(t.Context(), document.FormatXLSX, xlsxOf(map[string]string{"xl/styles.xml": styles}, `<row><c s="1"><v>`+value+`</v></c><c s="0"><v>`+value+`</v></c></row>`))
	if err != nil {
		t.Fatal(err)
	}
	return view.Parts[0].Rows[0].Cells[0]
}

func TestPercentagesOfASheet(t *testing.T) {
	for _, tc := range []struct{ code, value, want string }{
		{"0%", "0.15", "15%"},
		{"0.0%", "0.15", "15.0%"},
		{"0.00%", "1.5E-3", "0.15%"},
		{"0%", "12", "1200%"},
		{"0%", "0", "0%"},
		{"0.00%", "-0.15", "-15.00%"},
		{"0%", "-0.001", "-0%"}, // a little below zero

		// Half goes away from zero, of the number as somebody typed it: 0.285 is a little less in binary.
		{"0%", "0.005", "1%"},
		{"0%", "0.015", "2%"},
		{"0%", "-0.025", "-3%"},
		{"0%", "0.285", "29%"},
		{"0.00%", "1.0049999999999999E-2", "1.01%"},
		{"0.0%", "0.30000000000000004", "30.0%"},
		{"0%", "0.995", "100%"},

		{"0.00%;[Red]-0.00%", "0.15", "15.00%"},
		{"0.00%;[Red]-0.00%", "-0.15", "-15.00%"},
		{"0.0%_);(0.0%)", "0.15", "15.0%"},
		{"0.0%_);(0.0%)", "-0.15", "(15.0%)"},
		{`"▲ "0%;"▼ "0%;0.0%`, "0.15", "▲ 15%"},
		{`"▲ "0%;"▼ "0%;0.0%`, "-0.15", "▼ 15%"},
		{`"▲ "0%;"▼ "0%;0.0%`, "0", "0.0%"},
		{"_-* #,##0.0%_-;\\-* #,##0.0%_-;_-* \"-\"??_-;_-@_-", "-12.3456", "-1,234.6%"},
		// Only the color says that this is below zero.
		{"0.00%;[Red]0.00%", "-0.15", "-15.00%"},
		{"0%;[Color 3]0%", "-0.15", "-15%"},

		{"#,##0%", "1234567.891", "123,456,789%"},
		{"#,##0%", "1.5", "150%"},
		{"0.0##%", "0.155", "15.5%"},
		{"0.0##%", "0.1", "10.0%"},
		{"#.0%", "0.005", ".5%"},
		{"00%", "0.05", "05%"},
		{"0 %", "0.15", "15 %"},
		{`0%" of; the 100%"`, "0.15", "15% of; the 100%"},
		{`0\;%`, "0.15", "15;%"},
		{"[$-407]0.0%", "0.15", "15.0%"},

		// A % that is only a text, and what is more than a percentage.
		{`0.0"%"`, "15", "15"},
		{`0.0\%`, "15", "15"},
		{"0,%", "150", "150"},
		{"0.0E+00%", "0.15", "0.15"},
		{"[>=1]0%;0.0%", "0.15", "0.15"},
		{`0%;-0%;"-"`, "0", "0"},
		{"#%", "0", "0"},
		{"0%;-0%;", "0", "0"},
		{"0%", "1E+300", "1e+300"},
		{"0." + strings.Repeat("0", 300) + "%", "0.15", "0.15"},
	} {
		if got := formatted(t, 164, tc.code, tc.value); got != tc.want {
			t.Errorf("%s of %s: got %q, want %q", tc.code, tc.value, got, tc.want)
		}
	}
	for id, want := range map[int]string{0: "0.155", 2: "0.155", 9: "16%", 10: "15.50%", 12: "0.155"} {
		if got := formatted(t, id, "", "0.155"); got != want {
			t.Errorf("format %d: got %q, want %q", id, got, want)
		}
	}
}

func TestZerosBeforeANumberOfASheet(t *testing.T) {
	for _, tc := range []struct{ code, value, want string }{
		{"00000", "1234", "01234"},
		{"00000", "0", "00000"},
		{"00000", "12340", "12340"},
		{"00000", "123456", "123456"},
		{"00000", "1.234E+3", "01234"},
		{"00000", "-12", "-00012"},
		{"00000;[Red]00000", "-12", "-00012"},
		{"[$-407]00000", "1234", "01234"},
		{"00000", "12.5", "12.5"},
		{"00000", "1234567890123456789", "1234567890123456789"},

		// Everything else stays a plain number.
		{"0", "1234", "1234"},
		{"#,##0", "1234", "1234"},
		{"0,000", "12", "12"},
		{"00.00", "1.5", "1.5"},
		{`00000\-0000`, "12345678", "12345678"},
		{`"No. "000`, "7", "7"},
		{`#,##0.00\ "€"`, "1234.5", "1234.5"},
		{"[$$-409]#,##0.00", "1234.5", "1234.5"},
		{"# ?/?", "1.5", "1.5"},
		{"General", "1234", "1234"},
		{"@", "1234", "1234"},
	} {
		if got := formatted(t, 164, tc.code, tc.value); got != tc.want {
			t.Errorf("%s of %s: got %q, want %q", tc.code, tc.value, got, tc.want)
		}
	}
}

func TestOnlyNumbersHaveAFormat(t *testing.T) {
	styles := map[string]string{
		"xl/styles.xml":        `<styleSheet ` + sheetNS + `><numFmts><numFmt numFmtId="164" formatCode="00000"/><numFmt numFmtId="165" formatCode="yyyy\-mm\-dd"/></numFmts><cellXfs><xf numFmtId="9"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>`,
		"xl/sharedStrings.xml": `<sst ` + sheetNS + `><si><t>0.15</t></si></sst>`,
	}
	got := sheetText(t, styles, document.XLSXOptions{Formulas: true}, `<row><c s="0" t="s"><v>0</v></c><c s="1" t="inlineStr"><is><t>12</t></is></c><c s="0" t="str"><f>A1</f><v>0.15</v></c>`+
		`<c s="0" t="b"><v>1</v></c><c s="0" t="e"><v>#DIV/0!</v></c><c s="2"><v>45292</v></c><c s="0"><f>B1/2</f><v>0.15</v></c></row>`)
	if want := "| 0.15 | 12 | 0.15 (=A1) | TRUE | #DIV/0! | 2024-01-01 | 15% (=B1/2) |"; !strings.Contains(got, want) {
		t.Errorf("no %s in\n%s", want, got)
	}
}
