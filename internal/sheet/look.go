package sheet

import (
	"cmp"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"maps"
	"unique"
)

// Look is how cells look. What is missing is as in a new sheet.
type Look struct {
	Format    string  `json:"format,omitzero"`
	Bold      bool    `json:"bold,omitzero"`
	Italic    bool    `json:"italic,omitzero"`
	Underline bool    `json:"underline,omitzero"`
	Strike    bool    `json:"strike,omitzero"`
	Size      float64 `json:"size,omitzero"`
	Font      string  `json:"font,omitzero"`
	// Color is #rrggbb, or [5,0.4] for a color of the theme and how much lighter it is.
	Color  string `json:"color,omitzero"`
	Fill   string `json:"fill,omitzero"`
	Align  string `json:"align,omitzero"`
	Valign string `json:"valign,omitzero"`
	Wrap   bool   `json:"wrap,omitzero"`
	// Border are the lines around each cell, such as "thin #000000".
	Border Border `json:"border,omitzero"`
}

// Border are the lines at the sides of a cell.
type Border struct {
	Top    string `json:"top,omitzero"`
	Right  string `json:"right,omitzero"`
	Bottom string `json:"bottom,omitzero"`
	Left   string `json:"left,omitzero"`
}

// plain is how a cell of a new sheet looks. Saying so is the same as to say nothing.
func (l Look) tidy() Look {
	for _, one := range []struct {
		value *string
		usual string
	}{{&l.Format, "general"}, {&l.Font, "Inter"}, {&l.Align, "general"}, {&l.Valign, "bottom"}} {
		if *one.value == one.usual {
			*one.value = ""
		}
	}
	if l.Size == 12 {
		l.Size = 0
	}
	return l
}

// with returns the look after a change, which has only what is different. null takes
// something away.
func (l Look) with(change jsontext.Value) (Look, error) {
	if change.Kind() == 'n' {
		return Look{}, nil
	}
	err := json.Unmarshal(change, &l)
	return l.tidy(), err
}

// on returns the look of a cell where a row crosses a column with a look.
func (l Look) on(column Look) Look {
	return Look{
		cmp.Or(l.Format, column.Format),
		cmp.Or(l.Bold, column.Bold), cmp.Or(l.Italic, column.Italic), cmp.Or(l.Underline, column.Underline), cmp.Or(l.Strike, column.Strike),
		cmp.Or(l.Size, column.Size), cmp.Or(l.Font, column.Font), cmp.Or(l.Color, column.Color), cmp.Or(l.Fill, column.Fill),
		cmp.Or(l.Align, column.Align), cmp.Or(l.Valign, column.Valign), cmp.Or(l.Wrap, column.Wrap),
		cmp.Or(l.Border, column.Border),
	}
}

// style is a look that many cells share. The zero value is the one of a new sheet.
type style struct{ unique.Handle[Look] }

func styleOf(l Look) style {
	if l == (Look{}) {
		return style{}
	}
	return style{unique.Make(l)}
}

func (s style) look() Look {
	if s == (style{}) {
		return Look{}
	}
	return s.Value()
}

// Looks are those of a tab. A cell with one of its own has nothing from its row and column.
type Looks struct {
	columns, rows lines[style]
	cells         map[Cell]style
}

// More cells than this are not worth their time and memory.
const mostCells = 500_000

var errLarge = errors.New("the sheet is too large")

// below is what a cell has from its row and column.
func (l *Looks) below(c Cell) style {
	row, column := l.rows.at(c.Row), l.columns.at(c.Column)
	switch {
	case row == style{}:
		return column
	case column == style{}:
		return row
	}
	return styleOf(row.look().on(column.look()))
}

// At returns how a cell looks.
func (l *Looks) At(c Cell) Look { return l.at(c).look() }

func (l *Looks) at(c Cell) style {
	if own, ok := l.cells[c]; ok {
		return own
	}
	return l.below(c)
}

// Change changes how a range looks. The change has only what is different, and null takes
// something away.
func (l *Looks) Change(r Range, change jsontext.Value) (err error) {
	known := map[style]style{}
	after := func(s style) style {
		next, ok := known[s]
		if !ok {
			look, wrong := s.look().with(change)
			if wrong != nil {
				err = wrong
			}
			next = styleOf(look)
			known[s] = next
		}
		return next
	}
	own := map[Cell]style{}
	add := func(c Cell) { own[c] = after(l.at(c)) }
	// Cells on a row and a column with looks get one of their own. Otherwise, the row would
	// hide the change of the column, and the other way around.
	cross := func(r Range) error {
		if len(own)+r.size() > mostCells {
			return errLarge
		}
		for c := range r.cells {
			add(c)
		}
		return nil
	}
	switch {
	case r.isColumns():
		for _, s := range l.rows {
			if err := cross(Range{s.first, r.Left, s.last, r.Right}); err != nil {
				return err
			}
		}
	case r.isRows():
		for _, s := range l.columns {
			if err := cross(Range{r.Top, s.first, r.Bottom, s.last}); err != nil {
				return err
			}
		}
	default:
		if err := cross(r); err != nil {
			return err
		}
	}
	for c := range l.cells {
		if r.has(c) {
			add(c)
		}
	}
	if r.isColumns() {
		l.columns = l.columns.update(r.Left, r.Right, after)
	} else if r.isRows() {
		l.rows = l.rows.update(r.Top, r.Bottom, after)
	}
	if l.cells == nil {
		l.cells = map[Cell]style{}
	}
	maps.Copy(l.cells, own)
	l.tidy()
	if len(l.cells) > mostCells {
		return errLarge
	}
	return err
}

// tidy leaves out what cells have from their rows and columns anyway.
func (l *Looks) tidy() {
	maps.DeleteFunc(l.cells, func(c Cell, s style) bool { return s == l.below(c) })
}

func (l Looks) moved(m move) Looks {
	if m.columns {
		l.columns = l.columns.moved(m, lastColumn)
	} else {
		l.rows = l.rows.moved(m, lastRow)
	}
	// New cells in the middle of others look like them.
	cells := map[Cell]style{}
	for _, one := range cover(l.cells) {
		if r, left := m.cells(one.Range); left {
			for c := range r.cells {
				cells[c] = one.value
			}
		}
	}
	l.cells = cells
	l.tidy()
	return l
}

func (l Looks) MarshalJSONTo(out *jsontext.Encoder) error {
	names, looks := []string{}, []style{}
	add := func(r Range, s style) { names, looks = append(names, r.String()), append(looks, s) }
	for _, s := range l.columns {
		add(Range{1, s.first, lastRow, s.last}, s.value)
	}
	for _, s := range l.rows {
		add(Range{s.first, 1, s.last, lastColumn}, s.value)
	}
	for _, one := range cover(l.cells) {
		add(one.Range, one.value)
	}
	return writeObject(out, names, func(i int) any { return looks[i].look() })
}

func (l *Looks) UnmarshalJSONFrom(in *jsontext.Decoder) error {
	entries, err := readObject(in)
	if err != nil {
		return err
	}
	ranges := make([]Range, len(entries))
	for i, one := range entries {
		if err := ranges[i].UnmarshalText([]byte(one.name)); err != nil {
			return err
		}
	}
	*l = Looks{cells: map[Cell]style{}}
	for i, r := range ranges {
		if r.isColumns() || r.isRows() {
			if err := l.onLines(r, entries[i].value); err != nil {
				return err
			}
		}
	}
	for i, r := range ranges {
		if r.isColumns() || r.isRows() {
			continue
		}
		if len(l.cells)+r.size() > mostCells {
			return errLarge
		}
		known := map[style]style{}
		for c := range r.cells {
			before := l.cells[c]
			after, ok := known[before]
			if !ok {
				look, err := before.look().with(entries[i].value)
				if err != nil {
					return err
				}
				after = styleOf(look)
				known[before] = after
			}
			l.cells[c] = after
		}
	}
	return nil
}

func (l *Looks) onLines(r Range, change jsontext.Value) (err error) {
	after := func(s style) style {
		look, wrong := s.look().with(change)
		if wrong != nil {
			err = wrong
		}
		return styleOf(look)
	}
	if r.isColumns() {
		l.columns = l.columns.update(r.Left, r.Right, after)
	} else {
		l.rows = l.rows.update(r.Top, r.Bottom, after)
	}
	return err
}
