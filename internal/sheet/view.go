package sheet

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"slices"
)

// View is a part of a tab for someone who can't open it: as in the file, but with what the
// formulas give.
type View struct {
	// Tab has no ID and no layout, which nobody has to know.
	Tab jsontext.Value
	// Next is how many cells come before the rest, or 0.
	Next int
	// Formulas tells that there are some among the cells.
	Formulas bool
}

// Used is the range that has something in it, or empty.
func Used(t *Tab, results map[Cell]Result) string {
	var r Range
	add := func(other Range) {
		if r == (Range{}) {
			r = other
		}
		r = Range{min(r.Top, other.Top), min(r.Left, other.Left), max(r.Bottom, other.Bottom), max(r.Right, other.Right)}
	}
	for at := range t.Cells {
		add(Range{at.Row, at.Column, at.Row, at.Column})
	}
	for at := range results {
		add(Range{at.Row, at.Column, at.Row, at.Column})
	}
	if r == (Range{}) {
		return ""
	}
	return r.String()
}

// Look describes the cells of a range after the first ones, up to a size in bytes. The first
// part has everything else that the file says about the range too.
func (t *Tab) Look(r Range, results map[Cell]Result, skip, most int) (View, error) {
	var v View
	overlaps := func(other Range) bool {
		return other.Top <= r.Bottom && other.Bottom >= r.Top && other.Left <= r.Right && other.Right >= r.Left
	}
	shown := *t
	shown.ID, shown.Layout = "", ""
	shown.Cells, shown.Arrays, shown.Links, shown.Merged = nil, byRange[string]{}, byCell[string]{}, ranges{}
	for one, formula := range t.Arrays {
		if overlaps(one) {
			shown.Arrays[one] = formula
		}
	}
	for one := range t.Merged {
		if overlaps(one) {
			shown.Merged[one] = true
		}
	}
	for at, target := range t.Links {
		if r.has(at) {
			shown.Links[at] = target
		}
	}
	shown.Looks.cells = map[Cell]style{}
	for _, one := range cover(t.Looks.cells) {
		if overlaps(one.Range) {
			for at := range one.cells {
				shown.Looks.cells[at] = one.value
			}
		}
	}
	if skip > 0 {
		shown = Tab{Name: t.Name}
	}
	data, err := json.Marshal(shown, json.Deterministic(true))
	if err != nil {
		return v, err
	}
	var parts members
	if err = json.Unmarshal(data, &parts); err != nil {
		return v, err
	}
	parts = slices.DeleteFunc(parts, func(one member) bool {
		return one.name == "id" || string(one.value) == "{}" || string(one.value) == "[]"
	})
	size := len(data)

	var places []Cell
	for _, at := range placesOf(results) {
		if r.has(at) {
			places = append(places, at)
		}
	}
	var cells members
	for i, at := range places[min(max(0, skip), len(places)):] {
		value, err := json.Marshal(t.told(at, results[at], &v.Formulas))
		if err != nil {
			return v, err
		}
		// Rows stay whole, so that what belongs together comes at once.
		if size += len(value) + 8; most > 0 && size > most && i > 0 && at.Row != places[max(0, skip)+i-1].Row {
			v.Next = max(0, skip) + i
			break
		}
		cells = append(cells, member{at.String(), value})
	}
	v.Tab, err = json.Marshal(parts.set("cells", cells))
	return v, err
}

// Told is what someone hears about a cell: what is typed, and for a formula what it gives.
func (t *Tab) Told(at Cell, result Result) any {
	return t.told(at, result, new(bool))
}

func (t *Tab) told(at Cell, result Result, isFormula *bool) any {
	typed := t.Cells[at]
	if text, ok := typed.(string); typed != nil && (!ok || text == "" || text[0] != '=') {
		return typed
	}
	*isFormula = true
	told := []any{typed, result.Value}
	// How it looks is only worth telling when it is different.
	if plain, err := json.Marshal(result.Value); err != nil || result.Text != string(plain) && result.Text != result.Value {
		told = append(told, result.Text)
	}
	return told
}
