package sheet

import (
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
)

// WrongError tells the one who wrote a change what is wrong with it.
type WrongError string

func (e WrongError) Error() string { return string(e) }

func wrong(format string, args ...any) error { return WrongError(fmt.Sprintf(format, args...)) }

// change is what someone writes to change a tab: the parts of the file that are different.
// In those with names, such as cells, only the ones that it has change, and null takes one
// away. Anything else replaces what was there.
type change struct {
	// Delete and Insert are whole rows such as 3:5, and columns such as C:C. They come first, so
	// everything else names the places after them.
	Delete []Range `json:"delete"`
	Insert []Range `json:"insert"`

	Name          string         `json:"name"`
	Color         *string        `json:"color"`
	Hidden        *bool          `json:"hidden"`
	Grid          *bool          `json:"grid"`
	FrozenRows    *int           `json:"frozenRows"`
	FrozenColumns *int           `json:"frozenColumns"`
	Columns       members        `json:"columns"`
	Rows          members        `json:"rows"`
	Merged        *ranges        `json:"merged"`
	Cells         members        `json:"cells"`
	Arrays        members        `json:"arrays"`
	Links         members        `json:"links"`
	Looks         members        `json:"looks"`
	Rules         *[]members     `json:"rules"`
	Filter        jsontext.Value `json:"filter"`
}

// Changed are the cells of a tab that someone wrote, by its ID, with what they had before.
type Changed map[string]map[Cell]any

// Change changes tabs by their names, and adds the ones that are not there. newID gives
// another ID for each name.
func (e *Engine) Change(ctx context.Context, f *File, tabs jsontext.Value, newID func(string) string) (Changed, error) {
	var list members
	if err := json.Unmarshal(tabs, &list); err != nil {
		return nil, wrong("tabs is an object with the name of each tab.")
	}
	changes := make([]change, len(list))
	structure := false
	for i, one := range list {
		if one.value.Kind() == 'n' {
			structure = true
			continue
		}
		if err := json.Unmarshal(one.value, &changes[i], json.RejectUnknownMembers(true)); err != nil {
			return nil, wrong("The change of %s can't be read: %s.", one.name, reason(err))
		}
		structure = structure || len(changes[i].Delete)+len(changes[i].Insert) > 0 || changes[i].Name != ""
	}

	// Formulas follow what moves, so the engine does the same as the file.
	step := func(func(*model) error) error { return nil }
	run := func(do func() error) error { return do() }
	if structure {
		run = func(do func() error) error {
			return e.use(ctx, "en", zoneOf(f), func(m *model) error {
				m.open(f)
				m.tagRules(f)
				m.noteNames(f)
				step = func(do func(*model) error) error { return do(m) }
				if err := do(); err != nil {
					return err
				}
				return m.takeFormulas(f)
			})
		}
	}
	touched := make([]*Tab, len(list))
	err := run(func() (err error) {
		for i, one := range list {
			if touched[i], err = f.arrange(one, changes[i], step, newID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	written := Changed{}
	var fills []fill
	for i, t := range touched {
		if t == nil {
			continue
		}
		written[t.ID] = map[Cell]any{}
		more, err := t.write(changes[i], written[t.ID])
		if err != nil {
			return nil, err
		}
		for _, one := range more {
			one.tab = slices.Index(f.Tabs, t)
			fills = append(fills, one)
		}
	}
	if len(fills) > 0 {
		if err := e.fillFormulas(ctx, f, fills); err != nil {
			return nil, err
		}
	}
	// Names of a tab go with it.
	lost := func(one named) bool { return one.text("tab") != "" && f.Tab(one.text("tab")) == nil }
	f.Names, f.Functions = slices.DeleteFunc(f.Names, lost), slices.DeleteFunc(f.Functions, lost)
	return written, nil
}

// reason is what people can use of an error of the JSON package.
func reason(err error) string {
	var semantic *json.SemanticError
	if errors.As(err, &semantic) {
		at := strings.ReplaceAll(strings.Trim(string(semantic.JSONPointer), "/"), "/", ".")
		if errors.Is(err, json.ErrUnknownName) {
			return "there is no " + at
		}
		if semantic.Err != nil {
			return at + ": " + semantic.Err.Error()
		}
		return at + " has the wrong type"
	}
	return err.Error()
}

// arrange does what moves cells or changes names.
func (f *File) arrange(one member, c change, step func(func(*model) error) error, newID func(string) string) (*Tab, error) {
	t := f.Tab(cmp.Or(one.name, "\x00"))
	at := slices.Index(f.Tabs, t)
	if one.value.Kind() == 'n' {
		switch {
		case t == nil:
			return nil, wrong("There is no tab %s.", one.name)
		case len(f.Tabs) == 1:
			return nil, wrong("A sheet needs a tab.")
		}
		f.Tabs = slices.Delete(slices.Clone(f.Tabs), at, at+1)
		return nil, step(func(m *model) error { _, err := m.on("deleteSheet", at); return err })
	}
	if t == nil {
		name := strings.TrimSpace(one.name)
		if err := tabName(name); err != nil {
			return nil, err
		}
		t, at = &Tab{ID: newID("tab " + name)[:8], Name: name}, len(f.Tabs)
		f.Tabs = append(slices.Clone(f.Tabs), t)
		if err := step(func(m *model) error {
			_, err := m.on("newSheet")
			m.try("moveSheet", at+1, at) // in front of the one with the names
			m.try("renameSheet", at, name)
			return err
		}); err != nil {
			return nil, err
		}
	}
	if name := strings.TrimSpace(c.Name); name != "" && name != t.Name {
		if other := f.Tab(name); other != nil && other != t {
			return nil, wrong("There is already a tab %s.", name)
		}
		if err := tabName(name); err != nil {
			return nil, err
		}
		for _, list := range [][]named{f.Names, f.Functions} {
			for i, one := range list {
				if one.text("tab") == t.Name {
					list[i] = named{one.set("tab", name)}
				}
			}
		}
		t.Name = name
		if err := step(func(m *model) error { _, err := m.on("renameSheet", at, name); return err }); err != nil {
			return nil, err
		}
	}
	for i, r := range slices.Concat(c.Delete, c.Insert) {
		m := move{columns: r.isColumns(), at: r.Top, count: r.Bottom - r.Top + 1}
		what := "Rows"
		if m.columns {
			m.at, m.count, what = r.Left, r.Right-r.Left+1, "Columns"
		} else if !r.isRows() {
			return nil, wrong("insert and delete take whole rows such as 3:5 and whole columns such as C:C, and not %s.", r)
		}
		does := "insert"
		if i < len(c.Delete) {
			does = "delete"
		}
		if err := step(func(e *model) error {
			_, err := e.on(does+what, at, m.at, m.count)
			return err
		}); err != nil {
			return nil, wrong("%s of %s can't be done: %s.", r, t.Name, err)
		}
		if does == "delete" {
			m.count = -m.count
		}
		t.move(m)
		t.Layout = newID("layout " + t.ID)[:8]
	}
	return t, nil
}

func tabName(name string) error {
	if name == "" || len([]rune(name)) > 31 || strings.ContainsAny(name, `\/*?:[]`) || strings.HasPrefix(name, importPrefix) {
		return wrong(`The name of a tab has 1 to 31 characters, without \ / * ? : [ ].`)
	}
	return nil
}

func (t *Tab) move(m move) {
	t.Cells, t.Links = moved(t.Cells, m), moved(t.Links, m)
	arrays, merged := byRange[string]{}, ranges{}
	for r, formula := range t.Arrays {
		if r, left := m.cells(r); left {
			arrays[r] = formula
		}
	}
	for r := range t.Merged {
		if r, left := m.cells(r); left && r.size() > 1 {
			merged[r] = true
		}
	}
	t.Arrays, t.Merged = arrays, merged
	var rules []members
	for _, rule := range t.Rules {
		var places []string
		for _, name := range strings.Fields(rule.text("range")) {
			if r, ok := ParseRange(name); !ok {
				places = append(places, name)
			} else if r, left := m.cells(r); left {
				places = append(places, r.String())
			}
		}
		if len(places) > 0 {
			rules = append(rules, rule.set("range", strings.Join(places, " ")))
		}
	}
	t.Rules = rules
	t.Looks = t.Looks.moved(m)
	if m.columns {
		t.Columns.lines = t.Columns.moved(m, lastColumn)
	} else {
		t.Rows.lines = t.Rows.moved(m, lastRow)
	}
}

// fill is a value for a whole range. A formula changes from cell to cell.
type fill struct {
	tab     int
	to      Range
	formula string
}

// write changes what is in a tab and how it looks. written gets the cells with what they had.
func (t *Tab) write(c change, written map[Cell]any) (fills []fill, err error) {
	if c.Color != nil {
		t.Color = *c.Color
	}
	if c.Hidden != nil {
		t.Hidden = *c.Hidden
	}
	if c.Grid != nil {
		// The grid shows if nothing is said.
		if t.Grid = nil; !*c.Grid {
			t.Grid = c.Grid
		}
	}
	if c.FrozenRows != nil {
		t.FrozenRows = max(0, *c.FrozenRows)
	}
	if c.FrozenColumns != nil {
		t.FrozenColumns = max(0, *c.FrozenColumns)
	}
	t.Rows.rows = true
	for _, one := range slices.Concat(c.Columns, c.Rows) {
		list := &t.Columns
		if strings.ContainsAny(one.name, "0123456789") {
			list = &t.Rows
		}
		if err := list.change(one); err != nil {
			return nil, wrong("columns take names such as C or C:E with a size in pixels, and rows such as 3 or 3:5.")
		}
	}
	if c.Merged != nil {
		t.Merged = *c.Merged
	}
	if c.Rules != nil {
		t.Rules = *c.Rules
	}
	if c.Filter != nil {
		t.Filter = nil
		if c.Filter.Kind() == '{' {
			if err := json.Unmarshal(c.Filter, &t.Filter); err != nil {
				return nil, err
			}
		}
	}
	if t.Cells == nil {
		t.Cells = byCell[any]{}
	}
	if t.Links == nil {
		t.Links = byCell[string]{}
	}
	if t.Arrays == nil {
		t.Arrays = byRange[string]{}
	}
	for _, one := range c.Looks {
		r, ok := ParseRange(one.name)
		if !ok {
			return nil, wrong("%s in looks is no range.", one.name)
		}
		if err := json.Unmarshal(one.value, &Look{}, json.RejectUnknownMembers(true)); err != nil {
			return nil, wrong("The look of %s can't be read: %s.", one.name, reason(err))
		}
		if err := t.Looks.Change(r, one.value); err != nil {
			return nil, wrong("The look of %s can't be set: %s.", one.name, err)
		}
	}
	for _, one := range c.Cells {
		more, err := t.put(one, written)
		if err != nil {
			return nil, err
		}
		fills = append(fills, more...)
	}
	for _, one := range c.Arrays {
		r, ok := ParseRange(one.name)
		var formula string
		if !ok || json.Unmarshal(one.value, &formula) != nil && one.value.Kind() != 'n' {
			return nil, wrong("arrays take ranges with a formula, and not %s.", one.name)
		}
		if delete(t.Arrays, r); formula != "" {
			t.Arrays[r] = formula
			maps.DeleteFunc(t.Cells, func(at Cell, _ any) bool { return r.has(at) })
		}
	}
	for _, one := range c.Links {
		r, ok := ParseRange(one.name)
		var target string
		if !ok || r.size() != 1 || json.Unmarshal(one.value, &target) != nil && one.value.Kind() != 'n' {
			return nil, wrong("links take cells with a target, and not %s.", one.name)
		}
		at := r.first()
		if delete(t.Links, at); target == "" {
			continue
		}
		t.Links[at] = target
		// Without a look of its own, it gets that of a link anyway.
		if own, ok := t.Looks.cells[at]; ok {
			look := own.look()
			look.Underline, look.Color = true, cmp.Or(look.Color, "[10,0]")
			t.Looks.cells[at] = styleOf(look)
		}
	}
	return fills, nil
}

// put writes into the cells of a range: one value for all, or a list of rows from its first
// cell on.
func (t *Tab) put(one member, written map[Cell]any) (fills []fill, err error) {
	r, ok := ParseRange(one.name)
	if !ok {
		return nil, wrong("%s in cells is no cell or range.", one.name)
	}
	set := func(at Cell, v any) error {
		if at.Row > lastRow || at.Column > lastColumn {
			return wrong("%s reaches over the end of the sheet.", one.name)
		}
		if _, again := written[at]; !again {
			written[at] = t.Cells[at]
		}
		switch v := v.(type) {
		case nil:
			delete(t.Cells, at)
		case string:
			if delete(t.Cells, at); v != "" {
				t.Cells[at] = v
			}
		case float64, bool:
			t.Cells[at] = v
		default:
			return wrong("%s takes a text, a number, true, false or null.", at)
		}
		return nil
	}
	var value any
	if err := json.Unmarshal(one.value, &value); err != nil {
		return nil, err
	}
	if rows, ok := value.([]any); ok {
		// A list without lists in it is one row, or a column if the range is one.
		if !slices.ContainsFunc(rows, func(v any) bool { _, ok := v.([]any); return ok }) {
			if r.Left == r.Right && r.Bottom > r.Top {
				for y, v := range rows {
					rows[y] = []any{v}
				}
			} else {
				rows = []any{rows}
			}
		}
		for y, row := range rows {
			cells, ok := row.([]any)
			if !ok {
				return nil, wrong("A list in cells has a list for each row, such as [[1,2],[3,4]].")
			}
			for x, v := range cells {
				at := Cell{r.Top + y, r.Left + x}
				if r.size() > 1 && !r.has(at) {
					return nil, wrong("The list for %s has more than fits into it. Nothing outside of a range is written.", one.name)
				}
				if err := set(at, v); err != nil {
					return nil, err
				}
			}
		}
		return nil, nil
	}
	if value == nil || value == "" {
		maps.DeleteFunc(t.Cells, func(at Cell, _ any) bool { return r.has(at) })
		return nil, nil
	}
	if r.size() > mostCells {
		return nil, wrong("%s is too large to fill.", one.name)
	}
	for at := range r.cells {
		if err := set(at, value); err != nil {
			return nil, err
		}
	}
	if text, ok := value.(string); ok && r.size() > 1 && strings.HasPrefix(text, "=") {
		fills = append(fills, fill{to: r, formula: text})
	}
	return fills, nil
}

// fillFormulas writes a formula into ranges as the handle of the app does: what it names
// moves along from cell to cell.
func (e *Engine) fillFormulas(ctx context.Context, f *File, fills []fill) error {
	return e.use(ctx, "en", zoneOf(f), func(m *model) error {
		m.try("pauseEvaluation")
		m.addTabs(f)
		for _, one := range fills {
			r := one.to
			if _, err := m.on("setUserInput", one.tab, r.Top, r.Left, one.formula); err != nil {
				return wrong("The formula for %s can't be read: %s.", r, err)
			}
			if r.Bottom > r.Top {
				if _, err := m.on("autoFillRows", area(one.tab, Range{r.Top, r.Left, r.Top, r.Left}), r.Bottom); err != nil {
					return err
				}
			}
			if r.Right > r.Left {
				if _, err := m.on("autoFillColumns", area(one.tab, Range{r.Top, r.Left, r.Bottom, r.Left}), r.Right); err != nil {
					return err
				}
			}
			for at := range r.cells {
				content, err := m.text("getCellContent", one.tab, at.Row, at.Column)
				if err != nil {
					return err
				}
				// Another change of the same call can have written over it.
				if f.Tabs[one.tab].Cells[at] == any(one.formula) {
					f.Tabs[one.tab].Cells[at] = content
				}
			}
			m.try("rangeClearAll", one.tab, r.Top, r.Left, r.Bottom, r.Right)
		}
		return nil
	})
}

// Rules with a formula have a mark in place of their look, so that they can be found again.
// The file keeps it for that time too.
const ruleMark = "~mark"

var ruleFormulas = []string{"formula", "formula2"}

func (m *model) tagRules(f *File) {
	for i, t := range f.Tabs {
		for n, rule := range t.Rules {
			if rule.get("formula") == nil {
				continue
			}
			parts := rule.parts()
			scope := rule.text("range")
			delete(parts, "range")
			delete(parts, "look")
			mark := fmt.Sprintf("%q0", fmt.Sprint(ruleMark, n))
			parts["format"] = map[string]any{"num_fmt": map[string]any{"num_fmt_id": 0, "format_code": mark}}
			for name, usual := range map[string]any{"stop_if_true": false, "formula2": nil} {
				if parts[name] == nil {
					parts[name] = usual
				}
			}
			if m.try("addConditionalFormatting", i, scope, parts) {
				t.Rules[n] = rule.set(ruleMark, mark)
			}
		}
	}
}

func (m *model) takeRules(sheet int, t *Tab) error {
	if !slices.ContainsFunc(t.Rules, func(rule members) bool { return rule.get(ruleMark) != nil }) {
		return nil
	}
	v, err := m.value("getConditionalFormattingList", sheet)
	if err != nil {
		return err
	}
	list, _ := v.([]any)
	for _, v := range list {
		one, _ := v.(map[string]any)
		index, _ := one["index"].(float64)
		parts, _ := one["cf_rule"].(map[string]any)
		dxf, err := m.value("getDxfForConditionalFormatting", sheet, int(index))
		if err != nil {
			return err
		}
		look, _ := dxf.(map[string]any)
		format, _ := look["num_fmt"].(map[string]any)
		for i, rule := range t.Rules {
			if rule.get(ruleMark) == nil || rule.text(ruleMark) != format["format_code"] {
				continue
			}
			for _, name := range ruleFormulas {
				if formula, ok := parts[name].(string); ok && rule.get(name) != nil {
					rule = rule.set(name, formula)
				}
			}
			t.Rules[i] = rule
		}
	}
	for i, rule := range t.Rules {
		t.Rules[i] = slices.DeleteFunc(slices.Clone(rule), func(one member) bool { return one.name == ruleMark })
	}
	return nil
}

// takeFormulas reads back what the engine changed in formulas and ranges, while the cells
// are at their new places already.
func (m *model) takeFormulas(f *File) error {
	for i, t := range f.Tabs {
		read := func(at Cell, formula string) (string, error) {
			if !strings.HasPrefix(formula, "=") {
				return formula, nil
			}
			return m.text("getCellContent", i, at.Row, at.Column)
		}
		for at, v := range t.Cells {
			if text, ok := v.(string); ok {
				now, err := read(at, text)
				if err != nil {
					return err
				}
				t.Cells[at] = now
			}
		}
		for r, formula := range t.Arrays {
			now, err := read(r.first(), formula)
			if err != nil {
				return err
			}
			t.Arrays[r] = now
		}
		if err := m.takeRules(i, t); err != nil {
			return err
		}
		if len(t.Filter) > 0 {
			v, err := m.value("getAutoFilter", i)
			if err != nil {
				return err
			}
			if now, ok := v.(map[string]any); ok {
				t.Filter = t.Filter.set("range", now["range"])
				if now["columns"] != nil && t.Filter.get("columns") != nil {
					t.Filter = t.Filter.set("columns", now["columns"])
				}
			} else {
				t.Filter = nil
			}
		}
	}
	return m.takeNames(f)
}

// The engine leaves names where they are when cells move. But it changes the formula of a
// cell, so each name has one in a tab at the end.

func (m *model) noteNames(f *File) {
	sheet := len(f.Tabs)
	m.try("newSheet")
	m.try("renameSheet", sheet, importPrefix)
	for i, one := range slices.Concat(f.Names, f.Functions) {
		m.try("setUserInput", sheet, i+1, 1, "="+strings.TrimPrefix(one.text("formula"), "="))
	}
}

func (m *model) takeNames(f *File) error {
	row := 0
	for _, list := range [][]named{f.Names, f.Functions} {
		for i, one := range list {
			row++
			now, err := m.text("getCellContent", len(f.Tabs), row, 1)
			if err != nil {
				return err
			}
			formula := one.text("formula")
			if now = strings.TrimPrefix(now, "="); now != "" && now != strings.TrimPrefix(formula, "=") {
				list[i] = named{one.set("formula", now)}
			}
		}
	}
	return nil
}

// parts are the same for the engine.
func (m members) parts() map[string]any {
	found := map[string]any{}
	for _, one := range m {
		var v any
		if json.Unmarshal(one.value, &v) == nil {
			found[one.name] = v
		}
	}
	return found
}

// Name gives places and values a name for formulas in all tabs, by that name. null takes one away.
func (e *Engine) Name(ctx context.Context, f *File, names jsontext.Value) error {
	var list members
	if err := json.Unmarshal(names, &list); err != nil {
		return wrong("names is an object with a formula for each name.")
	}
	for _, one := range list {
		f.Names = slices.DeleteFunc(f.Names, func(old named) bool {
			return old.text("tab") == "" && strings.EqualFold(old.text("name"), one.name)
		})
		if one.value.Kind() == 'n' {
			continue
		}
		formula := strings.TrimPrefix(list.text(one.name), "=")
		if formula == "" {
			return wrong("names gives %s a formula such as Budget!$C$1, or null.", one.name)
		}
		added := members{}.set("name", one.name).set("formula", formula).set("hidden", false).set("comment", "")
		err := e.use(ctx, "en", zoneOf(f), func(m *model) error {
			m.addTabs(f)
			if _, err := m.on("newDefinedName", added.parts()); err != nil {
				return wrong("The name %s can't be given to %s: %s.", one.name, formula, err)
			}
			return nil
		})
		if err != nil {
			return err
		}
		f.Names = append(f.Names, named{added})
	}
	return nil
}
