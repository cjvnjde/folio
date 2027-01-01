package sheet

import (
	"bytes"
	"encoding/json/jsontext"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
)

// merger joins two versions of a sheet cell by cell. If both changed the same cell, the
// first one wins. A change wins over a deletion.
type merger struct{ clash bool }

// Merge joins two versions that started from the same one. If both changed the same cell,
// incoming wins when it is the later one. The summary tells people when that happened. When
// one of the files is no sheet, there is no result.
func Merge(base, current, incoming []byte, later bool) (result []byte, summary string) {
	from, err := Parse(base)
	first, errFirst := Parse(incoming)
	second, errSecond := Parse(current)
	if err != nil || errFirst != nil || errSecond != nil {
		return nil, ""
	}
	if !later {
		first, second = second, first
	}
	m := &merger{}
	merged := *first
	merged.Locale = pick(m, from.Locale, first.Locale, second.Locale)
	merged.Timezone = pick(m, from.Timezone, first.Timezone, second.Timezone)
	merged.Theme = pickAny(m, from.Theme, first.Theme, second.Theme)
	merged.Names = pickNamed(m, from.Names, first.Names, second.Names)
	merged.Functions = pickNamed(m, from.Functions, first.Functions, second.Functions)
	merged.Styles = pickNamed(m, from.Styles, first.Styles, second.Styles)
	merged.Rest = pickRest(m, from.Rest, first.Rest, second.Rest)
	id := func(t *Tab) string { return t.ID }
	merged.Tabs = pickList(from.Tabs, first.Tabs, second.Tabs, id, m.tab)
	if len(merged.Tabs) == 0 {
		merged.Tabs = first.Tabs
	}
	// Two new tabs can have the same name, which formulas could not tell apart.
	names := map[string]bool{}
	for i, t := range merged.Tabs {
		if name := freeName(t.Name, names); name != t.Name {
			renamed := *t
			renamed.Name = name
			merged.Tabs[i] = &renamed
		}
	}
	result, err = merged.Bytes()
	if err != nil {
		return nil, ""
	}
	if m.clash {
		summary = "Combined both sheets; kept one version of what both changed"
	}
	return result, summary
}

func pick[T comparable](m *merger, base, first, second T) T {
	return choose(m, base, first, second, func(a, b T) bool { return a == b })
}

func pickAny[T any](m *merger, base, first, second T) T {
	return choose(m, base, first, second, func(a, b T) bool { return reflect.DeepEqual(a, b) })
}

func choose[T any](m *merger, base, first, second T, same func(a, b T) bool) T {
	var none T
	switch {
	case same(first, second) || same(second, base):
		return first
	case same(first, base):
		return second
	}
	m.clash = true
	if same(first, none) {
		return second
	}
	return first
}

func pickMap[K comparable, V comparable](m *merger, base, first, second map[K]V) map[K]V {
	found := map[K]V{}
	all := maps.Clone(second)
	if all == nil {
		all = map[K]V{}
	}
	maps.Copy(all, first)
	var none V
	for key := range all {
		if v := pick(m, base[key], first[key], second[key]); v != none {
			found[key] = v
		}
	}
	return found
}

func pickRest(m *merger, base, first, second map[string]jsontext.Value) map[string]jsontext.Value {
	texts := func(rest map[string]jsontext.Value) map[string]string {
		found := map[string]string{}
		for name, v := range rest {
			found[name] = string(v)
		}
		return found
	}
	var found map[string]jsontext.Value
	for name, text := range pickMap(m, texts(base), texts(first), texts(second)) {
		if found == nil {
			found = map[string]jsontext.Value{}
		}
		found[name] = jsontext.Value(text)
	}
	return found
}

// pickList joins what has a name, in the order of the first one.
func pickList[T any](base, first, second []T, name func(T) string, join func(base, first, second T) (T, bool)) (found []T) {
	find := func(list []T, id string) (none T) {
		if i := slices.IndexFunc(list, func(one T) bool { return name(one) == id }); i >= 0 {
			return list[i]
		}
		return none
	}
	done := map[string]bool{}
	for _, one := range slices.Concat(first, second) {
		id := name(one)
		if done[id] {
			continue
		}
		done[id] = true
		if joined, left := join(find(base, id), find(first, id), find(second, id)); left {
			found = append(found, joined)
		}
	}
	return found
}

func pickNamed(m *merger, base, first, second []named) []named {
	// A name can belong to one tab only.
	id := func(one named) string { return one.text("name") + "\x00" + one.text("tab") }
	return pickList(base, first, second, id, func(base, first, second named) (named, bool) {
		v := pickAny(m, base, first, second)
		return v, v.members != nil
	})
}

func (m *merger) tab(base, first, second *Tab) (*Tab, bool) {
	if base == nil || first == nil || second == nil || first.Layout != second.Layout {
		// New or gone, or the cells are at other places.
		t := choose(m, base, first, second, sameTab)
		return t, t != nil
	}
	t := *first
	t.Name = pick(m, base.Name, first.Name, second.Name)
	t.Color = pick(m, base.Color, first.Color, second.Color)
	t.Hidden = pick(m, base.Hidden, first.Hidden, second.Hidden)
	t.Grid = pickAny(m, base.Grid, first.Grid, second.Grid)
	t.FrozenRows = pick(m, base.FrozenRows, first.FrozenRows, second.FrozenRows)
	t.FrozenColumns = pick(m, base.FrozenColumns, first.FrozenColumns, second.FrozenColumns)
	t.Columns.lines = pickLines(m, base.Columns.lines, first.Columns.lines, second.Columns.lines)
	t.Rows = sizes{pickLines(m, base.Rows.lines, first.Rows.lines, second.Rows.lines), true}
	t.Merged = pickMap(m, base.Merged, first.Merged, second.Merged)
	t.Cells = pickMap(m, base.Cells, first.Cells, second.Cells)
	t.Arrays = pickMap(m, base.Arrays, first.Arrays, second.Arrays)
	t.Links = pickMap(m, base.Links, first.Links, second.Links)
	t.Looks = m.looks(&base.Looks, &first.Looks, &second.Looks)
	t.Rules = pickAny(m, base.Rules, first.Rules, second.Rules)
	t.Filter = pickAny(m, base.Filter, first.Filter, second.Filter)
	t.Rest = pickRest(m, base.Rest, first.Rest, second.Rest)
	return &t, true
}

func sameTab(a, b *Tab) bool {
	if a == nil || b == nil {
		return a == b
	}
	one, err := (&File{Tabs: []*Tab{a}}).Bytes()
	other, wrong := (&File{Tabs: []*Tab{b}}).Bytes()
	return err == nil && wrong == nil && bytes.Equal(one, other)
}

func pickLines[T comparable](m *merger, base, first, second lines[T]) lines[T] {
	return mergeLines(base, first, second, func(base, first, second T) T { return pick(m, base, first, second) })
}

func (m *merger) looks(base, first, second *Looks) Looks {
	l := Looks{
		columns: mergeLines(base.columns, first.columns, second.columns, m.style),
		rows:    mergeLines(base.rows, first.rows, second.rows, m.style),
		cells:   map[Cell]style{},
	}
	// Someone can have cleared a cell that only the base has a look for.
	for _, one := range []*Looks{base, first, second} {
		for c := range one.cells {
			if _, done := l.cells[c]; !done {
				l.cells[c] = m.style(base.at(c), first.at(c), second.at(c))
			}
		}
	}
	l.tidy()
	return l
}

// style joins what one made bold and the other one colored.
func (m *merger) style(base, first, second style) style {
	if first == second || second == base {
		return first
	} else if first == base {
		return second
	}
	a, b, c := base.look(), first.look(), second.look()
	return styleOf(Look{
		pick(m, a.Format, b.Format, c.Format),
		pick(m, a.Bold, b.Bold, c.Bold), pick(m, a.Italic, b.Italic, c.Italic),
		pick(m, a.Underline, b.Underline, c.Underline), pick(m, a.Strike, b.Strike, c.Strike),
		pick(m, a.Size, b.Size, c.Size), pick(m, a.Font, b.Font, c.Font),
		pick(m, a.Color, b.Color, c.Color), pick(m, a.Fill, b.Fill, c.Fill),
		pick(m, a.Align, b.Align, c.Align), pick(m, a.Valign, b.Valign, c.Valign), pick(m, a.Wrap, b.Wrap, c.Wrap),
		pick(m, a.Border, b.Border, c.Border),
	})
}

// freeName returns the name of a tab, with a number if another one has it already.
func freeName(name string, taken map[string]bool) string {
	free := name
	for n := 2; taken[strings.ToLower(free)]; n++ {
		free = name + " " + strconv.Itoa(n)
	}
	taken[strings.ToLower(free)] = true
	return free
}
