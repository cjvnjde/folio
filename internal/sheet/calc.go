package sheet

import (
	"context"
	"encoding/json/v2"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Result is what a cell gives.
type Result struct {
	// Value is a number, a text, true or false. A date is 2026-11-17, as in the file.
	Value any
	// Text is how it looks in the sheet.
	Text string
	// Failed tells that the value is an error, such as #DIV/0!.
	Failed bool

	number *float64 // what it is for a formula
}

// Source finds another sheet by the name or path in a formula, as seen from the file at a
// path.
type Source func(from, name string) (path string, data []byte, found bool)

// What the engine knows about a cell.
const (
	kindNumber  = 1
	kindText    = 2
	kindBoolean = 4
	kindError   = 16
)

// Calculate returns what all cells give that have something, by the ID of their tab.
func (e *Engine) Calculate(ctx context.Context, path string, f *File, find Source) (map[string]map[Cell]Result, error) {
	return e.calculate(ctx, path, f, find, []string{path})
}

func (e *Engine) calculate(ctx context.Context, path string, f *File, find Source, trail []string) (found map[string]map[Cell]Result, err error) {
	files := map[string][]importedTab{}
	for _, name := range f.imports() {
		files[name] = nil
		other, data, ok := find(path, name)
		// One that leads back has no values, as in the browser.
		if !ok || slices.Contains(trail, other) || len(trail) >= 5 {
			continue
		}
		file, err := Parse(data)
		if err != nil {
			continue
		}
		values, err := e.calculate(ctx, other, file, find, append(slices.Clone(trail), other))
		if err != nil {
			return nil, err
		}
		for _, t := range file.Tabs {
			files[name] = append(files[name], importedTab{t.Name, values[t.ID]})
		}
	}
	err = e.use(ctx, "en", zoneOf(f), func(m *model) error {
		m.open(f)
		if len(files) > 0 {
			m.addImported(len(f.Tabs), files)
		}
		if f.Locale != "" {
			m.try("setLocale", f.Locale)
		}
		if _, err := m.on("resumeEvaluation"); err != nil {
			return err
		}
		if _, err := m.on("evaluate"); err != nil {
			return err
		}
		found, err = m.results(f)
		return err
	})
	return found, err
}

func zoneOf(f *File) string {
	if f.Timezone == "" {
		return "UTC"
	}
	return f.Timezone
}

func area(sheet int, r Range) map[string]any {
	return map[string]any{"sheet": sheet, "row": r.Top, "column": r.Left, "width": r.Right - r.Left + 1, "height": r.Bottom - r.Top + 1}
}

func (m *model) format(sheet int, r Range, format string) {
	m.try("updateRangeStyle", area(sheet, r), "num_fmt", format)
}

// open puts a file into the empty workbook, except for what changes no value: see
// openModel.ts.
func (m *model) open(f *File) {
	m.try("pauseEvaluation")
	m.addTabs(f)
	for i, t := range f.Tabs {
		m.fill(i, t)
	}
}

// addTabs adds the tabs without their cells, and all that has a name.
func (m *model) addTabs(f *File) {
	for i, t := range f.Tabs {
		if i > 0 {
			m.try("newSheet")
		}
		m.try("renameSheet", i, t.Name)
	}
	add := func(name string, list []named) {
		for _, one := range list {
			parts := one.parts()
			delete(parts, "tab")
			if at := slices.IndexFunc(f.Tabs, func(t *Tab) bool { return t.Name == one.text("tab") }); at >= 0 {
				parts["scope"] = at
			}
			m.try(name, parts)
		}
	}
	add("newDefinedName", f.Names)
	add("newNamedFunction", f.Functions)
}

func (m *model) fill(sheet int, t *Tab) {
	for r := range t.Merged {
		m.try("mergeCells", area(sheet, r))
	}
	lined := false
	for _, s := range t.Looks.columns {
		if format := s.value.look().Format; format != "" {
			lined = true
			m.format(sheet, Range{1, s.first, lastRow, s.last}, format)
		}
	}
	for _, s := range t.Looks.rows {
		if format := s.value.look().Format; format != "" {
			lined = true
			m.format(sheet, Range{s.first, 1, s.last, lastColumn}, format)
		}
	}
	formats := map[Cell]string{}
	for at, s := range t.Looks.cells {
		if format := s.look().Format; format != "" {
			formats[at] = format
		} else if lined {
			formats[at] = "general"
		}
	}
	for _, one := range cover(formats) {
		m.format(sheet, one.Range, one.value)
	}

	hidden := map[Cell]bool{}
	for r := range t.Merged {
		if r.size() <= mostCells {
			for at := range r.cells {
				hidden[at] = at != r.first()
			}
		}
	}
	for _, at := range placesOf(t.Cells) {
		if hidden[at] {
			continue
		}
		value := t.Cells[at]
		text, isText := value.(string)
		format := t.Looks.At(at).Format
		if isText {
			if number, usual, ok := momentOf(text); ok {
				if value = number; format == "" {
					format = usual
				}
			}
		}
		content := typed(value)
		// A file that someone else wrote can have a formula that no one could type.
		if !m.try("setUserInput", sheet, at.Row, at.Column, content) {
			m.try("setUserInput", sheet, at.Row, at.Column, "'"+content)
		}
		// What is typed can bring a format along, such as that of the cells in a formula.
		if format == "" && (!isText && strings.Contains(content, "e") || strings.HasPrefix(content, "=")) {
			format = "general"
		}
		if format != "" {
			m.format(sheet, Range{at.Row, at.Column, at.Row, at.Column}, format)
		}
	}
	for r, formula := range t.Arrays {
		m.try("setUserArrayFormula", sheet, r.Top, r.Left, r.Right-r.Left+1, r.Bottom-r.Top+1, formula)
		format := t.Looks.At(r.first()).Format
		if format == "" {
			format = "general"
		}
		m.format(sheet, Range{r.Top, r.Left, r.Top, r.Left}, format)
	}
	// SUBTOTAL leaves out rows that are hidden.
	for _, s := range t.Rows.lines {
		if s.value.hidden {
			m.try("setRowsHidden", sheet, s.first, s.last, true)
		}
	}
	m.filter(sheet, t)
}

func (m *model) filter(sheet int, t *Tab) {
	if len(t.Filter) == 0 {
		return
	}
	data, err := json.Marshal(t.Filter)
	filter := map[string]any{"columns": []any{}}
	if err == nil && json.Unmarshal(data, &filter) == nil {
		m.try("setAutoFilter", sheet, filter)
	}
}

// shown is a cell as the engine gives it.
type shown struct {
	at           Cell
	kind         int
	text, format string
}

// scan reads all cells with something in them. Only what a formula fills in can be right of
// those in the file, without a gap between them.
func (m *model) scan(sheet, right int) (found []shown, err error) {
	for column := 1; column <= lastColumn; column++ {
		rows, err := m.numbers("getRowsWithData", sheet, column)
		if err != nil {
			return nil, err
		}
		filled := false
		for len(rows) > 0 {
			// Small gaps are read along. That is faster than to ask again.
			n := 1
			for n < len(rows) && rows[n]-rows[n-1] < 8 {
				n++
			}
			top := rows[0]
			v, err := m.value("getCellsBlock", sheet, top, column, 1, rows[n-1]-top+1)
			if err != nil {
				return nil, err
			}
			block, _ := v.(map[string]any)
			styles, _ := block["styles"].([]any)
			indices, _ := block["style_indices"].([]any)
			texts, _ := block["texts"].([]any)
			for _, v := range texts {
				one, _ := v.(map[string]any)
				row, _ := one["row"].(float64)
				kind, _ := one["cell_type"].(float64)
				text, _ := one["text"].(string)
				cell := shown{Cell{int(row), column}, int(kind), text, ""}
				if i := int(row) - top; i >= 0 && i < len(indices) {
					at, _ := indices[i].(float64)
					if int(at) < len(styles) {
						outer, _ := styles[int(at)].(map[string]any)
						style, _ := outer["style"].(map[string]any)
						cell.format, _ = style["num_fmt"].(string)
					}
				}
				found = append(found, cell)
				filled = true
			}
			rows = rows[n:]
		}
		if !filled && column > right {
			break
		}
	}
	return found, nil
}

// results reads what the cells give. Afterwards, the numbers have another format.
func (m *model) results(f *File) (map[string]map[Cell]Result, error) {
	found := map[string]map[Cell]Result{}
	formats := map[string]map[Cell]string{}
	rights := make([]int, len(f.Tabs))
	for i, t := range f.Tabs {
		for at := range t.Cells {
			rights[i] = max(rights[i], at.Column)
		}
		for r := range t.Arrays {
			rights[i] = max(rights[i], r.Right)
		}
		cells, err := m.scan(i, rights[i])
		if err != nil {
			return nil, err
		}
		found[t.ID], formats[t.ID] = map[Cell]Result{}, map[Cell]string{}
		numbers := map[Cell]bool{}
		for _, one := range cells {
			r := Result{Value: one.text, Text: one.text}
			switch one.kind {
			case kindNumber:
				numbers[one.at], formats[t.ID][one.at] = true, one.format
			case kindBoolean:
				r.Value = one.text == "TRUE"
			case kindError:
				r.Failed = true
			}
			found[t.ID][one.at] = r
		}
		// The engine gives a number only in a format. This one has all digits that it knows.
		for _, one := range cover(numbers) {
			m.format(i, one.Range, "0.00000000000000E+00")
		}
	}
	m.try("setLocale", "en")
	for i, t := range f.Tabs {
		if len(formats[t.ID]) == 0 {
			continue
		}
		cells, err := m.scan(i, rights[i])
		if err != nil {
			return nil, err
		}
		for _, one := range cells {
			format, isNumber := formats[t.ID][one.at]
			if !isNumber {
				continue
			}
			number, err := strconv.ParseFloat(one.text, 64)
			if err != nil {
				continue
			}
			r := found[t.ID][one.at]
			r.number, r.Value = &number, numberValue(number, format)
			found[t.ID][one.at] = r
		}
	}
	return found, nil
}

// IMPORTRANGE("Budget", "Trip!A1:B9") gives cells of another sheet: see imports.ts. Their
// values are in tabs at the end of the workbook, and a function finds them there.

const importPrefix = "~folio"

type importedTab struct {
	name  string
	cells map[Cell]Result
}

// The first argument of the function: a text, or the name of a cell that has one.
var importing = regexp.MustCompile(`(?i)\bIMPORTRANGE\s*\(\s*(?:"((?:[^"]|"")*)"|(?:('(?:[^']|'')+'|[\p{L}\p{N}_.]+)!)?(\$?[A-Z]{1,3}\$?[0-9]+))`)

// imports are the names of the other files that the formulas use.
func (f *File) imports() []string {
	names := map[string]bool{}
	look := func(t *Tab, formula string) {
		for _, found := range importing.FindAllStringSubmatch(formula, -1) {
			name := strings.ReplaceAll(found[1], `""`, `"`)
			if r, ok := ParseRange(found[3]); ok {
				if other := found[2]; other != "" {
					if other[0] == '\'' {
						other = strings.ReplaceAll(other[1:len(other)-1], "''", "'")
					}
					t = f.Tab(other)
				}
				if t != nil {
					name, _ = t.Cells[r.first()].(string)
					name = strings.TrimPrefix(name, "'")
				}
			}
			if name != "" {
				names[name] = true
			}
		}
	}
	for _, t := range f.Tabs {
		for _, v := range t.Cells {
			if text, ok := v.(string); ok && strings.HasPrefix(text, "=") {
				look(t, text)
			}
		}
		for _, formula := range t.Arrays {
			look(t, formula)
		}
	}
	return slices.Sorted(maps.Keys(names))
}

// Errors stay what they are, and anything else is a text.
var errorText = regexp.MustCompile(`^#[A-Z/0!?]+$`)

func (m *model) addImported(tabs int, files map[string][]importedTab) {
	list := tabs
	m.try("newSheet")
	m.try("renameSheet", list, importPrefix)
	m.try("newNamedFunction", map[string]any{
		"name": "IMPORTRANGE", "hidden": true,
		"parameters": []any{map[string]any{"name": "file"}, map[string]any{"name": "range"}},
		"formula": `=INDIRECT(VLOOKUP(file&"|"&SUBSTITUTE(IFERROR(LEFT(range,FIND("!",range)-1),""),"'",""),` +
			`'` + importPrefix + `'!$A$1:$B$9999,2,FALSE)&MID(range,IFERROR(FIND("!",range),0)+1,99))`,
	})
	row := 0
	for _, file := range slices.Sorted(maps.Keys(files)) {
		for i, t := range files[file] {
			tabs++
			name := importPrefix + strconv.Itoa(row+1)
			m.try("newSheet")
			m.try("renameSheet", tabs, name)
			for _, at := range placesOf(t.cells) {
				r := t.cells[at]
				content := "'" + r.Text
				if r.number != nil {
					content = typed(*r.number)
				} else if v, ok := r.Value.(bool); ok {
					content = typed(v)
				} else if r.Failed && errorText.MatchString(r.Text) {
					content = r.Text
				}
				m.try("setUserInput", tabs, at.Row, at.Column, content)
			}
			// A range without a tab means the first one.
			aliases := []string{t.name}
			if i == 0 {
				aliases = append(aliases, "")
			}
			for _, alias := range aliases {
				row++
				m.try("setUserInput", list, row, 1, fmt.Sprintf("'%s|%s", file, strings.ReplaceAll(alias, "'", "")))
				m.try("setUserInput", list, row, 2, fmt.Sprintf("''%s'!", name))
			}
		}
	}
}
