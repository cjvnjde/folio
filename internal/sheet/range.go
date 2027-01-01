package sheet

import (
	"cmp"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Names of cells and ranges, such as A1, A1:B2, C:D and 3:5.

const (
	lastRow    = 1_048_576
	lastColumn = 16_384
)

// Cell is a place in a tab. Both count from 1.
type Cell struct{ Row, Column int }

// Range is a rectangle of cells.
type Range struct{ Top, Left, Bottom, Right int }

func byPlace(a, b Cell) int { return cmp.Or(a.Row-b.Row, a.Column-b.Column) }

func columnName(column int) (name string) {
	for ; column > 0; column = (column - 1) / 26 {
		name = string(rune('A'+(column-1)%26)) + name
	}
	return name
}

func (c Cell) String() string { return columnName(c.Column) + strconv.Itoa(c.Row) }

func (r Range) isColumns() bool { return r.Top == 1 && r.Bottom == lastRow }
func (r Range) isRows() bool    { return r.Left == 1 && r.Right == lastColumn && !r.isColumns() }
func (r Range) size() int       { return (r.Bottom - r.Top + 1) * (r.Right - r.Left + 1) }
func (r Range) first() Cell     { return Cell{r.Top, r.Left} }
func (r Range) has(c Cell) bool {
	return c.Row >= r.Top && c.Row <= r.Bottom && c.Column >= r.Left && c.Column <= r.Right
}

func (r Range) cells(yield func(Cell) bool) {
	for row := r.Top; row <= r.Bottom; row++ {
		for column := r.Left; column <= r.Right; column++ {
			if !yield(Cell{row, column}) {
				return
			}
		}
	}
}

func (r Range) String() string {
	first, last := r.first().String(), Cell{r.Bottom, r.Right}.String()
	switch {
	case r.isColumns():
		first, last = columnName(r.Left), columnName(r.Right)
	case r.isRows():
		first, last = strconv.Itoa(r.Top), strconv.Itoa(r.Bottom)
	case first == last:
		return first
	}
	return first + ":" + last
}

var rangeEnd = regexp.MustCompile(`^\$?([A-Za-z]{1,3})?\$?([1-9][0-9]{0,6})?$`)

// ParseRange reads the name of a range.
func ParseRange(name string) (r Range, ok bool) {
	from, to, two := strings.Cut(strings.TrimSpace(name), ":")
	if !two {
		to = from
	}
	a, b := rangeEnd.FindStringSubmatch(from), rangeEnd.FindStringSubmatch(to)
	if a == nil || b == nil || a[0] == "" || b[0] == "" || (a[1] == "") != (b[1] == "") || (a[2] == "") != (b[2] == "") {
		return r, false
	}
	// Only C:D and 3:5 can go without the other half.
	if !two && (a[1] == "" || a[2] == "") {
		return r, false
	}
	r = Range{1, 1, lastRow, lastColumn}
	if a[1] != "" {
		r.Left, r.Right = columnAt(a[1]), columnAt(b[1])
	}
	if a[2] != "" {
		r.Top, _ = strconv.Atoi(a[2])
		r.Bottom, _ = strconv.Atoi(b[2])
	}
	r.Top, r.Bottom = min(r.Top, r.Bottom), max(r.Top, r.Bottom)
	r.Left, r.Right = min(r.Left, r.Right), max(r.Left, r.Right)
	return r, r.Right <= lastColumn && r.Bottom <= lastRow
}

func columnAt(name string) (column int) {
	for _, letter := range strings.ToUpper(name) {
		column = column*26 + int(letter-'A') + 1
	}
	return column
}

// The names are also those of the values in the file.

func (c Cell) MarshalText() ([]byte, error)  { return []byte(c.String()), nil }
func (r Range) MarshalText() ([]byte, error) { return []byte(r.String()), nil }

func (c *Cell) UnmarshalText(name []byte) error {
	r, ok := ParseRange(string(name))
	if !ok || r.size() != 1 {
		return fmt.Errorf("%q is no cell", name)
	}
	*c = r.first()
	return nil
}

func (r *Range) UnmarshalText(name []byte) (err error) {
	var ok bool
	if *r, ok = ParseRange(string(name)); !ok {
		err = fmt.Errorf("%q is no range", name)
	}
	return err
}

// covered is a rectangle of cells with the same value.
type covered[T any] struct {
	Range
	value T
}

// cover joins cells of the same kind to rectangles, from the top left.
func cover[T comparable](cells map[Cell]T) (found []covered[T]) {
	done := make(map[Cell]bool, len(cells))
	for _, at := range placesOf(cells) {
		if done[at] {
			continue
		}
		kind := cells[at]
		same := func(row, column int) bool {
			c := Cell{row, column}
			other, there := cells[c]
			return there && other == kind && !done[c]
		}
		r := Range{at.Row, at.Column, at.Row, at.Column}
		for same(at.Row, r.Right+1) {
			r.Right++
		}
		for wide := true; wide; {
			for column := r.Left; column <= r.Right && wide; column++ {
				wide = same(r.Bottom+1, column)
			}
			if wide {
				r.Bottom++
			}
		}
		for c := range r.cells {
			done[c] = true
		}
		found = append(found, covered[T]{r, kind})
	}
	return found
}

func placesOf[T any](cells map[Cell]T) []Cell {
	places := make([]Cell, 0, len(cells))
	for at := range cells {
		places = append(places, at)
	}
	slices.SortFunc(places, byPlace)
	return places
}

// move is a change of the rows or columns from a place on: there are count more of them, or
// fewer if it is negative.
type move struct {
	columns   bool
	at, count int
}

// lines returns where neighbors are afterwards, or false if none is left of them. New ones
// between them belong to them.
func (m move) lines(first, last, end int) (int, int, bool) {
	if first == 1 && last == end {
		return first, last, true
	}
	until := m.at // the first one behind those that go
	if m.count < 0 {
		until -= m.count
	}
	switch {
	case first >= until:
		first += m.count
	case first >= m.at:
		first = m.at
	}
	switch {
	case last >= until:
		last += m.count
	case last >= m.at:
		last = m.at - 1
	}
	last = min(last, end)
	return first, last, first <= last
}

// cells does the same for a range.
func (m move) cells(r Range) (_ Range, left bool) {
	if m.columns {
		r.Left, r.Right, left = m.lines(r.Left, r.Right, lastColumn)
	} else {
		r.Top, r.Bottom, left = m.lines(r.Top, r.Bottom, lastRow)
	}
	return r, left
}

func (m move) cell(c Cell) (Cell, bool) {
	r, left := m.cells(Range{c.Row, c.Column, c.Row, c.Column})
	return r.first(), left
}

// moved returns what is in the cells afterwards.
func moved[T any](cells map[Cell]T, m move) map[Cell]T {
	found := make(map[Cell]T, len(cells))
	for at, v := range cells {
		if at, left := m.cell(at); left {
			found[at] = v
		}
	}
	return found
}
