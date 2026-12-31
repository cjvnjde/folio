package document

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"golang.org/x/text/unicode/norm"
)

const (
	maxXLSXCells      = 500_000
	maxXLSXCol        = 16384
	maxXLSXRow        = 1_048_576
	maxXLSXRenderCols = 200
	// With less room than this, a sheet isn't worth to be started.
	leastXLSXText = 1024
)

type xlsxSheetInfo struct {
	name   string
	target string
	hidden bool
}

type xlsxCell struct {
	col     int // 0-based
	value   string
	formula string
	// How far the cell is from the one that formula was written for.
	down, right int
}

type xlsxRow struct {
	num   int // 1-based
	cells []xlsxCell
}

type cellRange struct {
	sheet  string
	minCol int // 0-based, -1 = unbounded
	maxCol int // 0-based, -1 = unbounded
	minRow int // 1-based, -1 = unbounded
	maxRow int // 1-based, -1 = unbounded
}

func parseXLSX(ctx context.Context, data []byte, opts XLSXOptions) (Document, error) {
	doc, _, err := readXLSX(ctx, data, opts, false)
	return doc, err
}

// readXLSX reads a workbook, and with look also the rows of its sheets.
func readXLSX(ctx context.Context, data []byte, opts XLSXOptions, look bool) (Document, []Part, error) {
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, nil, err
	}
	wbPath, err := xlsxWorkbookPath(z)
	if err != nil {
		return Document{}, nil, err
	}
	wbXML, err := z.read(wbPath)
	if err != nil {
		if errors.Is(err, errMissingEntry) {
			return Document{}, nil, ErrBroken
		}
		return Document{}, nil, err
	}
	wbDir := path.Dir(wbPath)
	if wbDir == "." {
		wbDir = ""
	}
	rels, err := z.readRels(relsPathFor(wbPath))
	if err != nil {
		return Document{}, nil, err
	}
	relTarget := make(map[string]string, len(rels))
	relType := make(map[string]string, len(rels))
	sharedStringsPath := resolveRelPath(wbDir, "sharedStrings.xml")
	stylesPath := resolveRelPath(wbDir, "styles.xml")
	for _, r := range rels {
		target := resolveRelPath(wbDir, r.Target)
		relTarget[r.ID] = target
		relType[r.ID] = r.Type
		switch {
		case strings.HasSuffix(r.Type, "/sharedStrings"):
			sharedStringsPath = target
		case strings.HasSuffix(r.Type, "/styles"):
			stylesPath = target
		}
	}

	sheets, date1904, err := parseXLSXWorkbook(wbXML, relTarget, relType, z)
	if err != nil {
		return Document{}, nil, err
	}
	if len(sheets) == 0 {
		return Document{}, nil, ErrBroken
	}
	if len(sheets) > maxZipEntries {
		return Document{}, nil, ErrTooLarge // Each one is a file of the archive.
	}

	sheetNames := make([]string, len(sheets))
	for i, sh := range sheets {
		sheetNames[i] = sh.name
	}

	var rng *cellRange
	selectedSheet := strings.TrimSpace(opts.Sheet)
	if strings.TrimSpace(opts.Range) != "" {
		parsed, err := parseA1Range(opts.Range)
		if err != nil {
			return Document{}, nil, err
		}
		rng = &parsed
		if parsed.sheet != "" {
			if selectedSheet != "" && !strings.EqualFold(norm.NFC.String(selectedSheet), norm.NFC.String(parsed.sheet)) {
				return Document{}, nil, fmt.Errorf("%w: sheet %q does not match range sheet %q", ErrBadRange, selectedSheet, parsed.sheet)
			}
			selectedSheet = parsed.sheet
		}
	}

	// Determine which sheet indices to parse and render.
	indices := make([]int, 0, len(sheets))
	if selectedSheet != "" {
		idx := findSheetIndex(sheets, selectedSheet)
		if idx < 0 {
			return Document{}, nil, fmt.Errorf("%w: %q (available sheets: %s)", ErrNoSheet, selectedSheet, strings.Join(sheetNames, ", "))
		}
		indices = append(indices, idx)
	} else {
		for i := range sheets {
			indices = append(indices, i)
		}
	}

	sharedStrings, err := parseXLSXSharedStrings(z, sharedStringsPath)
	if err != nil {
		return Document{}, nil, err
	}
	dateStyles, err := parseXLSXDateStyles(z, stylesPath)
	if err != nil {
		return Document{}, nil, err
	}

	doc := Document{
		Format: FormatXLSX,
		Title:  z.readCoreTitle(),
		Unit:   "sheet",
		Sheets: sheetNames,
	}

	reader := &xlsxReader{sharedStrings: sharedStrings, dateStyles: dateStyles, date1904: date1904, rng: rng, formulas: opts.Formulas}
	var parts []Part
	places := maxLookPlaces
	totalText := 0
	for _, idx := range indices {
		if err := ctx.Err(); err != nil {
			return Document{}, nil, err
		}
		sh := sheets[idx]
		part := Part{Name: sh.name, Hidden: sh.hidden}
		label := fmt.Sprintf("Sheet %d: %s", idx+1, sh.name)
		left := textLimit - totalText - len(label) - 16
		if left < leastXLSXText {
			doc.Sections = append(doc.Sections, Section{
				Label: label,
				Name:  sh.name,
				Text:  "… (left out, as the sheets before it are too long; use sheet in read_asset to read it)",
			})
			parts = append(parts, Part{Name: sh.name, Hidden: sh.hidden, More: true})
			continue
		}
		wsXML, err := z.read(sh.target)
		if errors.Is(err, errMissingEntry) {
			totalText += len(label) + 32
			doc.Sections = append(doc.Sections, Section{
				Label: label,
				Name:  sh.name,
				Text:  "(Empty sheet)",
			})
			parts = append(parts, part)
			continue
		}
		if err != nil {
			return Document{}, nil, err
		}
		rows, totalSheetRows, err := reader.sheet(ctx, wsXML)
		if err != nil {
			return Document{}, nil, err
		}
		rendered := renderXLSXSheet(rows, totalSheetRows, sh.hidden, opts.Formulas, left)
		totalText += len(label) + len(rendered) + 16
		doc.Sections = append(doc.Sections, Section{
			Label: label,
			Name:  sh.name,
			Text:  rendered,
		})
		if look {
			part.showRows(rows, &places)
		}
		parts = append(parts, part)
	}

	return doc, parts, nil
}

// maxLookPlaces is how many places for cells, also empty ones, all sheets together show.
const maxLookPlaces = 600_000

// showRows takes the rows of a sheet as long as there are places left.
func (p *Part) showRows(rows []xlsxRow, places *int) {
	cols, clipped := columnsOf(rows)
	p.More = clipped > 0
	index := make(map[int]int, len(cols))
	for i, col := range cols {
		index[col] = i
		p.Columns = append(p.Columns, colName(col))
	}
	for _, row := range rows {
		shown := Row{Number: row.num}
		for _, c := range row.cells {
			i, ok := index[c.col]
			if !ok {
				continue
			}
			for len(shown.Cells) <= i {
				shown.Cells = append(shown.Cells, "")
			}
			shown.Cells[i] = formatCellDisplay(c, false)
		}
		if *places -= len(shown.Cells); *places < 0 {
			p.More = true
			return
		}
		if len(shown.Cells) > 0 {
			p.Rows = append(p.Rows, shown)
		}
	}
}

func xlsxWorkbookPath(z *safeZip) (string, error) {
	rels, err := z.readRels("_rels/.rels")
	if err != nil {
		return "", err
	}
	for _, r := range rels {
		if strings.HasSuffix(r.Type, "/officeDocument") && r.Target != "" {
			p := resolveRelPath("", r.Target)
			if z.has(p) {
				return p, nil
			}
		}
	}
	if z.has("xl/workbook.xml") {
		return "xl/workbook.xml", nil
	}
	return "", ErrBroken
}

var numberedSheetRe = regexp.MustCompile(`(?i)^xl/worksheets/sheet(\d+)\.xml$`)

func parseXLSXWorkbook(data []byte, relTarget, relType map[string]string, z *safeZip) ([]xlsxSheetInfo, bool, error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	var sheets []xlsxSheetInfo
	date1904 := false
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, false, ErrBroken
		}
		se, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		switch se.Name.Local {
		case "workbookPr":
			v := strings.ToLower(xmlAttr(se, "date1904"))
			date1904 = v == "1" || v == "true"
		case "sheet":
			name := xmlAttr(se, "name")
			rID := xmlRelID(se)
			target := relTarget[rID]
			if typ := relType[rID]; typ != "" && !strings.HasSuffix(typ, "/worksheet") {
				continue // skip chartsheets/macrosheets
			}
			if target == "" {
				target = fmt.Sprintf("xl/worksheets/sheet%d.xml", len(sheets)+1)
			}
			if name == "" {
				name = fmt.Sprintf("Sheet%d", len(sheets)+1)
			}
			state := xmlAttr(se, "state")
			sheets = append(sheets, xlsxSheetInfo{name: name, target: target, hidden: state == "hidden" || state == "veryHidden"})
		}
	}
	if len(sheets) == 0 {
		type numbered struct {
			n    int
			path string
		}
		var found []numbered
		for _, p := range z.names {
			if m := numberedSheetRe.FindStringSubmatch(p); len(m) == 2 {
				n, _ := strconv.Atoi(m[1])
				found = append(found, numbered{n, p})
			}
		}
		slices.SortFunc(found, func(a, b numbered) int { return a.n - b.n })
		for i, f := range found {
			sheets = append(sheets, xlsxSheetInfo{name: fmt.Sprintf("Sheet%d", i+1), target: f.path})
		}
	}
	return sheets, date1904, nil
}

func parseXLSXSharedStrings(z *safeZip, ssPath string) ([]string, error) {
	data, err := z.read(ssPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	var out []string
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return nil, ErrBroken
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "si" {
			continue
		}
		txt, err := readXLSXRichText(dec)
		if err != nil {
			return nil, err
		}
		out = append(out, txt)
	}
}

// readXLSXRichText reads text inside <si> or <is>, concatenating <t> while skipping <rPh> phonetic runs.
func readXLSXRichText(dec *xml.Decoder) (string, error) {
	var b strings.Builder
	depth := 1
	for depth > 0 {
		tok, err := dec.Token()
		if err != nil {
			return "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "rPh", "phoneticPr":
				if err := skipElement(dec); err != nil {
					return "", err
				}
			case "t":
				txt, err := readCharData(dec)
				if err != nil {
					return "", err
				}
				b.WriteString(unescapeXLSX(txt))
			default:
				depth++
			}
		case xml.EndElement:
			depth--
		}
	}
	return b.String(), nil
}

var xlsxEscape = regexp.MustCompile(`_x[0-9A-Fa-f]{4}_`)

// unescapeXLSX reads the signs that XML can't have or that would get lost, such as _x000D_ for
// a line break of Windows.
func unescapeXLSX(text string) string {
	return xlsxEscape.ReplaceAllStringFunc(text, func(escaped string) string {
		code, _ := strconv.ParseUint(escaped[2:6], 16, 16)
		if r := rune(code); utf8.ValidRune(r) {
			return string(r)
		}
		return escaped
	})
}

type dateKind uint8

const (
	dateNone dateKind = iota
	dateOnly
	timeOnly
	dateTime
	// A length of time, which can be longer than a day.
	hours
	minutes
	seconds
)

var elapsedUnit = map[byte]dateKind{'h': hours, 'm': minutes, 's': seconds}

func parseXLSXDateStyles(z *safeZip, stylesPath string) ([]dateKind, error) {
	data, err := z.read(stylesPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	customFmts := make(map[int]string)
	var cellXfs []dateKind
	inCellXfs := false

	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return cellXfs, nil
		}
		if err != nil {
			return cellXfs, nil
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "numFmt":
				if id, err := strconv.Atoi(xmlAttr(v, "numFmtId")); err == nil {
					customFmts[id] = xmlAttr(v, "formatCode")
				}
			case "cellXfs":
				inCellXfs = true
			case "xf":
				if inCellXfs {
					id, _ := strconv.Atoi(xmlAttr(v, "numFmtId"))
					cellXfs = append(cellXfs, classifyNumFmt(id, customFmts[id]))
				}
			}
		case xml.EndElement:
			if v.Name.Local == "cellXfs" {
				inCellXfs = false
			}
		}
	}
}

func classifyNumFmt(id int, code string) dateKind {
	switch {
	case id >= 14 && id <= 17, id >= 27 && id <= 31, id >= 34 && id <= 36, id >= 50 && id <= 58:
		return dateOnly
	case id == 46:
		return hours
	case id >= 18 && id <= 21, id == 32, id == 33, id == 45, id == 47:
		return timeOnly
	case id == 22:
		return dateTime
	}
	if code == "" {
		return dateNone
	}
	// Strip quoted strings, bracketed tags ([Red], [$-409]), and escaped chars. [h], [mm] or
	// [s] is a length of time.
	var clean strings.Builder
	inQuote, inBracket := false, false
	bracket := 0
	for i := 0; i < len(code); i++ {
		c := code[i]
		switch {
		case c == '"' && !inBracket:
			inQuote = !inQuote
		case inQuote:
		case c == '[':
			inBracket, bracket = true, i+1
		case c == ']' && inBracket:
			inBracket = false
			if unit := strings.ToLower(code[bracket:i]); unit != "" && strings.Trim(unit, unit[:1]) == "" && elapsedUnit[unit[0]] != dateNone {
				return elapsedUnit[unit[0]]
			}
		case inBracket:
		case c == '\\' || c == '_' || c == '*':
			i++ // skip next literal char
		default:
			clean.WriteByte(c)
		}
	}
	s := strings.ToLower(clean.String())
	// Only check the first (positive) format section before ';'.
	s, _, _ = strings.Cut(s, ";")
	hasTime := strings.ContainsAny(s, "hs")
	// Without a time, m is a month and not a minute.
	hasDate := strings.ContainsAny(s, "yd") || strings.Contains(s, "m") && !hasTime
	switch {
	case hasDate && hasTime:
		return dateTime
	case hasDate:
		return dateOnly
	case hasTime:
		return timeOnly
	default:
		return dateNone
	}
}

// formatElapsed writes a length of time, given in days, as a spreadsheet shows it.
func formatElapsed(days float64, unit dateKind) string {
	sign := ""
	if days < 0 {
		sign = "-"
	}
	secs := int64(math.Round(math.Abs(days) * 86400))
	switch unit {
	case minutes:
		return fmt.Sprintf("%s%d:%02d", sign, secs/60, secs%60)
	case seconds:
		return fmt.Sprintf("%s%d", sign, secs)
	default:
		return fmt.Sprintf("%s%d:%02d:%02d", sign, secs/3600, secs/60%60, secs%60)
	}
}

func formatExcelDate(serial float64, kind dateKind, date1904 bool) string {
	if kind >= hours && math.Abs(serial) <= 2958465 {
		return formatElapsed(serial, kind)
	}
	if math.IsNaN(serial) || math.IsInf(serial, 0) || serial < 0 || serial > 2958465 {
		return strconv.FormatFloat(serial, 'f', -1, 64)
	}
	days := int(math.Floor(serial))
	frac := serial - float64(days)
	secs := int(math.Round(frac * 86400))
	if secs >= 86400 {
		days++
		secs = 0
	}
	var base time.Time
	if date1904 {
		base = time.Date(1904, 1, 1, 0, 0, 0, 0, time.UTC)
	} else {
		// Excel 1900 date system includes fictitious 1900-02-29 (serial 60).
		if days >= 60 {
			base = time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)
		} else {
			base = time.Date(1899, 12, 31, 0, 0, 0, 0, time.UTC)
		}
	}
	t := base.AddDate(0, 0, days).Add(time.Duration(secs) * time.Second)
	switch kind {
	case dateOnly:
		return t.Format("2006-01-02")
	case timeOnly:
		return t.Format("15:04:05")
	case dateTime:
		if secs == 0 {
			return t.Format("2006-01-02")
		}
		return t.Format("2006-01-02 15:04:05")
	default:
		return strconv.FormatFloat(serial, 'f', -1, 64)
	}
}

// xlsxReader reads the sheets of a workbook.
type xlsxReader struct {
	sharedStrings []string
	dateStyles    []dateKind
	date1904      bool
	rng           *cellRange // only these cells
	formulas      bool
	cells         int // of all sheets so far

	// The formulas that a column or row of cells of the sheet has together. Only the first
	// cell has the text, and the others its number.
	shared map[string]sharedFormula
}

type sharedFormula struct {
	text     string
	row, col int
}

func (r *xlsxReader) wantsRow(row int) bool {
	return r.rng == nil || (r.rng.minRow <= 0 || row >= r.rng.minRow) && (r.rng.maxRow <= 0 || row <= r.rng.maxRow)
}

func (r *xlsxReader) wantsCol(col int) bool {
	return r.rng == nil || (r.rng.minCol < 0 || col >= r.rng.minCol) && (r.rng.maxCol < 0 || col <= r.rng.maxCol)
}

func (r *xlsxReader) sheet(ctx context.Context, data []byte) (rows []xlsxRow, totalRows int, err error) {
	r.shared = map[string]sharedFormula{}
	dec := xml.NewDecoder(bytes.NewReader(data))
	lastRow := 0
	rowCount := 0
	for {
		if rowCount%256 == 0 {
			if err := ctx.Err(); err != nil {
				return nil, 0, err
			}
		}
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return rows, totalRows, nil
		}
		if err != nil {
			return nil, 0, ErrBroken
		}
		se, ok := tok.(xml.StartElement)
		if !ok || se.Name.Local != "row" {
			continue
		}
		rowCount++
		rowNum := lastRow + 1
		if rAttr := xmlAttr(se, "r"); rAttr != "" {
			if n, err := strconv.Atoi(rAttr); err == nil && n >= 1 && n <= maxXLSXRow {
				rowNum = n
			}
		}
		lastRow = rowNum
		totalRows = max(totalRows, rowNum)

		// A row outside of the range can have a formula that one in it shares.
		if !r.wantsRow(rowNum) && !r.formulas {
			if err := skipElement(dec); err != nil {
				return nil, 0, err
			}
			continue
		}

		cells, err := r.row(dec, rowNum)
		if err != nil {
			return nil, 0, err
		}
		if len(cells) > 0 {
			rows = append(rows, xlsxRow{num: rowNum, cells: cells})
		}
	}
}

func (r *xlsxReader) row(dec *xml.Decoder, rowNum int) ([]xlsxCell, error) {
	var cells []xlsxCell
	nextCol := 0
	for {
		tok, err := dec.Token()
		if err != nil {
			return nil, ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			if v.Name.Local != "c" {
				if err := skipElement(dec); err != nil {
					return nil, err
				}
				continue
			}
			col := nextCol
			if ref := xmlAttr(v, "r"); ref != "" {
				if parsedCol, _, ok := parseCellRef(ref); ok {
					col = parsedCol
				}
			}
			nextCol = col + 1
			if col < 0 || col >= maxXLSXCol {
				if err := skipElement(dec); err != nil {
					return nil, err
				}
				continue
			}
			wanted := r.wantsRow(rowNum) && r.wantsCol(col)
			if !wanted && !r.formulas {
				if err := skipElement(dec); err != nil {
					return nil, err
				}
				continue
			}

			cellType := xmlAttr(v, "t")
			styleIdx, _ := strconv.Atoi(xmlAttr(v, "s"))
			rawVal, formula, shared, inlineStr, err := readXLSXCellBody(dec)
			if err != nil {
				return nil, err
			}
			cell := xlsxCell{col: col, formula: formula}
			if shared != "" {
				if first, ok := r.shared[shared]; formula == "" && ok {
					cell.formula, cell.down, cell.right = first.text, rowNum-first.row, col-first.col
				} else if formula != "" {
					r.shared[shared] = sharedFormula{formula, rowNum, col}
				}
			}
			if !wanted {
				continue
			}
			cell.value = decodeXLSXCellValue(cellType, styleIdx, rawVal, inlineStr, r.sharedStrings, r.dateStyles, r.date1904)
			if cell.value == "" && cell.formula == "" {
				continue
			}
			r.cells++
			if r.cells > maxXLSXCells {
				return nil, ErrTooLarge
			}
			cells = append(cells, cell)
		case xml.EndElement:
			return cells, nil
		}
	}
}

// readXLSXCellBody reads a cell. shared is the number of a formula that it has together with
// others.
func readXLSXCellBody(dec *xml.Decoder) (val, formula, shared, inlineStr string, err error) {
	for {
		tok, err := dec.Token()
		if err != nil {
			return "", "", "", "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "v":
				val, err = readCharData(dec)
				if err != nil {
					return "", "", "", "", err
				}
			case "f":
				if xmlAttr(v, "t") == "shared" {
					shared = xmlAttr(v, "si")
				}
				formula, err = readCharData(dec)
				if err != nil {
					return "", "", "", "", err
				}
			case "is":
				inlineStr, err = readXLSXRichText(dec)
				if err != nil {
					return "", "", "", "", err
				}
			default:
				if err := skipElement(dec); err != nil {
					return "", "", "", "", err
				}
			}
		case xml.EndElement:
			return val, strings.TrimSpace(formula), shared, inlineStr, nil
		}
	}
}

func decodeXLSXCellValue(
	cellType string,
	styleIdx int,
	rawVal, inlineStr string,
	sharedStrings []string,
	dateStyles []dateKind,
	date1904 bool,
) string {
	switch cellType {
	case "s":
		idx, err := strconv.Atoi(strings.TrimSpace(rawVal))
		if err != nil || idx < 0 || idx >= len(sharedStrings) {
			return ""
		}
		return sharedStrings[idx]
	case "inlineStr":
		return inlineStr
	case "str":
		return unescapeXLSX(rawVal)
	case "e", "d":
		return rawVal
	case "b":
		if strings.TrimSpace(rawVal) == "1" {
			return "TRUE"
		}
		if strings.TrimSpace(rawVal) == "0" {
			return "FALSE"
		}
		return rawVal
	default: // numeric ("n" or "")
		trimmed := strings.TrimSpace(rawVal)
		if trimmed == "" {
			return ""
		}
		if styleIdx >= 0 && styleIdx < len(dateStyles) && dateStyles[styleIdx] != dateNone {
			if serial, err := strconv.ParseFloat(trimmed, 64); err == nil {
				return formatExcelDate(serial, dateStyles[styleIdx], date1904)
			}
		}
		return formatXLSXNumber(trimmed)
	}
}

func formatXLSXNumber(raw string) string {
	// Clean noisy IEEE-754 float tails like 0.30000000000000004 while preserving integers & exact
	// values. A spreadsheet has 15 digits too.
	if !strings.ContainsAny(raw, ".eE") {
		return raw
	}
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return raw
	}
	return strconv.FormatFloat(f, 'g', 15, 64)
}

// columnsOf are the columns to show of these rows, and how many more there are. A stray cell at
// XFD1 does not bring 16,384 empty ones along.
func columnsOf(rows []xlsxRow) (cols []int, clipped int) {
	colSet := make(map[int]bool)
	minCol, maxCol := maxXLSXCol, -1
	for _, r := range rows {
		for _, c := range r.cells {
			colSet[c.col] = true
			minCol = min(minCol, c.col)
			maxCol = max(maxCol, c.col)
		}
	}
	if maxCol < 0 {
		return nil, 0
	}
	if maxCol-minCol+1 <= maxXLSXRenderCols {
		for c := minCol; c <= maxCol; c++ {
			cols = append(cols, c)
		}
		return cols, 0
	}
	cols = slices.Sorted(maps.Keys(colSet))
	if len(cols) > maxXLSXRenderCols {
		clipped = len(cols) - maxXLSXRenderCols
		cols = cols[:maxXLSXRenderCols]
	}
	return cols, clipped
}

// renderXLSXSheet writes the rows as a table, up to budget bytes. Many cells can share one
// long text, so it looks at the size of a row before it writes it. With formulas, the table
// has the numbers of its rows and the letters of its columns, which the formulas name.
func renderXLSXSheet(rows []xlsxRow, totalSheetRows int, hidden, showFormulas bool, budget int) string {
	if len(rows) == 0 {
		return "(Empty sheet)"
	}
	cols, clippedCols := columnsOf(rows)
	if len(cols) == 0 {
		return "(Empty sheet)"
	}
	colIndex := make(map[int]int, len(cols))
	for i, c := range cols {
		colIndex[c] = i
	}

	firstRow, lastRow := rows[0].num, rows[len(rows)-1].num
	rangeLabel := fmt.Sprintf("%s%d:%s%d", colName(cols[0]), firstRow, colName(cols[len(cols)-1]), lastRow)

	var b strings.Builder
	b.WriteByte('(')
	if hidden {
		b.WriteString("hidden sheet, ")
	}
	fmt.Fprintf(&b, "%d rows × %d cols, %s)\n\n", len(rows), len(cols), rangeLabel)

	// writeRow writes nothing if there is no room for the row. Rows without any cell before it
	// are named, as those below would seem to have other numbers.
	last := firstRow - 1
	writeRow := func(r xlsxRow) bool {
		vals := make([]string, len(cols))
		empty := ""
		if skipped := r.num - last - 1; skipped == 1 && !showFormulas {
			empty = fmt.Sprintf("| (row %d is empty) |%s\n", last+1, strings.Repeat("  |", len(cols)-1))
		} else if skipped > 1 && !showFormulas {
			empty = fmt.Sprintf("| (rows %d to %d are empty) |%s\n", last+1, r.num-1, strings.Repeat("  |", len(cols)-1))
		}
		left := budget - b.Len() - len(empty) - 3*len(cols) - 16
		for _, c := range r.cells {
			idx, ok := colIndex[c.col]
			if !ok {
				continue
			}
			if len(c.value)+len(c.formula) > left {
				return false
			}
			vals[idx] = escapeTableCell(formatCellDisplay(c, showFormulas))
			left -= len(vals[idx])
		}
		if left < 0 {
			return false
		}
		last = r.num
		b.WriteString(empty)
		if showFormulas {
			fmt.Fprintf(&b, "| %d ", r.num)
		}
		b.WriteByte('|')
		for _, v := range vals {
			b.WriteByte(' ')
			b.WriteString(v)
			b.WriteString(" |")
		}
		b.WriteByte('\n')
		return true
	}
	line := func() {
		b.WriteByte('|')
		for range cols {
			b.WriteString(" --- |")
		}
		b.WriteByte('\n')
	}

	if showFormulas {
		b.WriteString("| |")
		for _, col := range cols {
			b.WriteString(" " + colName(col) + " |")
		}
		b.WriteString("\n| --- ")
		line()
	}
	shown := 0
	for shown < len(rows) && writeRow(rows[shown]) {
		if shown++; shown == 1 && !showFormulas {
			line()
		}
	}

	var notes []string
	switch {
	case shown == 0:
		notes = append(notes, fmt.Sprintf("row %d is too long to show; use sheet and range in read_asset to read specific cells", firstRow))
	case shown < len(rows):
		notes = append(notes, fmt.Sprintf("truncated at row %d of %d; use sheet and range in read_asset to read specific cells", rows[shown-1].num, max(totalSheetRows, lastRow)))
	}
	if clippedCols > 0 {
		notes = append(notes, fmt.Sprintf("%d more columns omitted; pass range to inspect them", clippedCols))
	}
	if len(notes) > 0 {
		fmt.Fprintf(&b, "\n… (%s)", strings.Join(notes, "; "))
	}
	return strings.TrimSpace(b.String())
}

// shiftFormula moves the cells that a formula names as a spreadsheet does when somebody
// fills it down or to the right: A1 becomes A2, and $A$1 stays.
func shiftFormula(formula string, down, right int) string {
	if down == 0 && right == 0 {
		return formula
	}
	var out strings.Builder
	for at := 0; at < len(formula); {
		// A text, the name of a sheet, or a column of a table by its name.
		if end := map[byte]string{'"': "\"", '\'': "'", '[': "]"}[formula[at]]; end != "" {
			size := len(formula) - at
			if i := strings.Index(formula[at+1:], end); i >= 0 {
				size = i + 2
			}
			out.WriteString(formula[at : at+size])
			at += size
			continue
		}
		word := strings.IndexFunc(formula[at:], func(r rune) bool {
			return r != '$' && r != '_' && r != '.' && r != ':' && !unicode.IsLetter(r) && !unicode.IsDigit(r)
		})
		if word < 0 {
			word = len(formula) - at
		}
		if word == 0 {
			_, word = utf8.DecodeRuneInString(formula[at:])
			out.WriteString(formula[at : at+word])
			at += word
			continue
		}
		text := formula[at : at+word]
		at += word
		// The name of a function or of a sheet can look like a cell, too: LOG10(…), Q1!A1.
		name := ""
		if at < len(formula) && (formula[at] == '(' || formula[at] == '!') {
			i := strings.LastIndexByte(text, ':') + 1 // A1:INDEX(…)
			text, name = text[:i], text[i:]
		}
		cells, colon := strings.CutSuffix(text, ":")
		out.WriteString(shiftRange(cells, down, right))
		if colon {
			out.WriteByte(':')
		}
		out.WriteString(name)
	}
	return out.String()
}

var cellOrRange = regexp.MustCompile(`^(\$?)([A-Za-z]{0,3})(\$?)(\d{0,7})$`)

// shiftRange moves A1, A1:B2, A:B or 1:2. Anything else stays.
func shiftRange(text string, down, right int) string {
	ends := strings.Split(text, ":")
	for i, end := range ends {
		m := cellOrRange.FindStringSubmatch(end)
		if m == nil || m[2] == "" && m[4] == "" || len(ends) == 1 && (m[2] == "" || m[4] == "") {
			return text
		}
		// A $ before a row without a column is in the first group.
		fixedCol, fixedRow := m[1] != "", m[3] != "" || m[2] == "" && m[1] != ""
		col, row := m[2], m[4]
		if col != "" && !fixedCol {
			n, _, ok := parseRangeEndpoint(col)
			if !ok || n+right < 0 || n+right >= maxXLSXCol {
				return "#REF!"
			}
			col = colName(n + right)
		}
		if row != "" && !fixedRow {
			n, err := strconv.Atoi(row)
			if err != nil || n+down < 1 || n+down > maxXLSXRow {
				return "#REF!"
			}
			row = strconv.Itoa(n + down)
		}
		ends[i] = m[1] + col + m[3] + row
	}
	return strings.Join(ends, ":")
}

func formatCellDisplay(c xlsxCell, showFormulas bool) string {
	if c.value == "" || showFormulas {
		c.formula = shiftFormula(c.formula, c.down, c.right)
	}
	switch {
	case showFormulas && c.formula != "" && c.value != "":
		return fmt.Sprintf("%s (=%s)", c.value, c.formula)
	case showFormulas && c.formula != "":
		return "=" + c.formula
	case c.value != "":
		return c.value
	case c.formula != "":
		return "=" + c.formula
	default:
		return ""
	}
}

func findSheetIndex(sheets []xlsxSheetInfo, query string) int {
	query = strings.TrimSpace(query)
	for i, sh := range sheets {
		if sh.name == query {
			return i
		}
	}
	folded := strings.ToLower(norm.NFC.String(query))
	for i, sh := range sheets {
		if strings.ToLower(norm.NFC.String(sh.name)) == folded {
			return i
		}
	}
	if n, err := strconv.Atoi(query); err == nil && n >= 1 && n <= len(sheets) {
		return n - 1
	}
	return -1
}

// parseA1Range parses ranges like "A1:F50", "B3", "Sheet2!A1:D10", "'Lab Data'!A1:D10", "A:C", or "1:20".
func parseA1Range(raw string) (cellRange, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return cellRange{}, ErrBadRange
	}
	out := cellRange{minCol: -1, maxCol: -1, minRow: -1, maxRow: -1}
	if bang := strings.LastIndexByte(s, '!'); bang >= 0 {
		sh := strings.TrimSpace(s[:bang])
		if strings.HasPrefix(sh, "'") && strings.HasSuffix(sh, "'") && len(sh) >= 2 {
			sh = strings.ReplaceAll(sh[1:len(sh)-1], "''", "'")
		}
		out.sheet = sh
		s = strings.TrimSpace(s[bang+1:])
	}
	startStr, endStr, hasColon := strings.Cut(s, ":")
	startCol, startRow, ok := parseRangeEndpoint(startStr)
	if !ok {
		return cellRange{}, fmt.Errorf("%w: %q (use A1 notation such as A1:F50)", ErrBadRange, raw)
	}
	endCol, endRow := startCol, startRow
	if hasColon {
		var okEnd bool
		endCol, endRow, okEnd = parseRangeEndpoint(endStr)
		if !okEnd {
			return cellRange{}, fmt.Errorf("%w: %q (use A1 notation such as A1:F50)", ErrBadRange, raw)
		}
		// Require matching endpoint types (both have cols or both have rows).
		if (startCol >= 0) != (endCol >= 0) || (startRow > 0) != (endRow > 0) {
			return cellRange{}, fmt.Errorf("%w: %q (use A1 notation such as A1:F50)", ErrBadRange, raw)
		}
	}
	if startCol >= 0 && endCol >= 0 && startCol > endCol {
		return cellRange{}, fmt.Errorf("%w: start column is after end column in %q", ErrBadRange, raw)
	}
	if startRow > 0 && endRow > 0 && startRow > endRow {
		return cellRange{}, fmt.Errorf("%w: start row is after end row in %q", ErrBadRange, raw)
	}
	out.minCol, out.maxCol, out.minRow, out.maxRow = startCol, endCol, startRow, endRow
	return out, nil
}

func parseRangeEndpoint(s string) (col, row int, ok bool) {
	s = strings.TrimSpace(strings.ReplaceAll(s, "$", ""))
	if s == "" {
		return -1, -1, false
	}
	i := 0
	for i < len(s) && ((s[i] >= 'A' && s[i] <= 'Z') || (s[i] >= 'a' && s[i] <= 'z')) {
		i++
	}
	letters, digits := s[:i], s[i:]
	col, row = -1, -1
	if letters != "" {
		c := 0
		for j := range len(letters) {
			ch := letters[j]
			if ch >= 'a' && ch <= 'z' {
				ch -= 'a' - 'A'
			}
			c = c*26 + int(ch-'A'+1)
			if c > maxXLSXCol {
				return -1, -1, false
			}
		}
		col = c - 1
	}
	if digits != "" {
		n, err := strconv.Atoi(digits)
		if err != nil || n < 1 || n > maxXLSXRow {
			return -1, -1, false
		}
		row = n
	}
	return col, row, col >= 0 || row > 0
}

func parseCellRef(ref string) (col, row int, ok bool) {
	c, r, ok := parseRangeEndpoint(ref)
	return c, r, ok && c >= 0 && r > 0
}

func colName(col int) string {
	var buf [8]byte
	i := len(buf)
	for n := col + 1; n > 0; {
		n--
		i--
		buf[i] = byte('A' + n%26)
		n /= 26
	}
	return string(buf[i:])
}
