// Package sheet reads, changes, merges and calculates the spreadsheets of the vault.
//
//   - file.go is the file of a sheet, with range.go, lines.go, look.go and value.go for its parts
//   - merge.go joins two versions of one
//   - edit.go changes one, and calc.go finds out what the formulas give
//   - engine.go and host.go run IronCalc, the engine of the app, in a sandbox
//
// web/src/editor/sheet has the same for the browser. Both write the same bytes.
package sheet

import (
	"bytes"
	"cmp"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"path"
	"slices"
	"strconv"
	"strings"
)

// Ext is the extension of the file.
const Ext = ".sheet"

// Is tells whether a path is that of a sheet.
func Is(name string) bool { return strings.EqualFold(path.Ext(name), Ext) }

const fileType = "folio-sheet"

// File is what someone typed into a sheet and how it looks, and never what the formulas give.
type File struct {
	Type      string  `json:"type"`
	Version   int     `json:"version"`
	Locale    string  `json:"locale,omitzero"`
	Timezone  string  `json:"timezone,omitzero"`
	Theme     members `json:"theme,omitzero"`
	Names     []named `json:"names,omitzero"`
	Functions []named `json:"functions,omitzero"`
	Styles    []named `json:"styles,omitzero"`
	Tabs      []*Tab  `json:"tabs"`

	Rest map[string]jsontext.Value `json:",embed"`
}

// Tab is one of the tabs.
type Tab struct {
	// ID stays the same when the name changes.
	ID   string `json:"id"`
	Name string `json:"name"`
	// Layout is another one after rows or columns moved. Cells of two versions only fit
	// together with the same one.
	Layout        string `json:"layout,omitzero"`
	Color         string `json:"color,omitzero"`
	Hidden        bool   `json:"hidden,omitzero"`
	Grid          *bool  `json:"grid,omitzero"`
	FrozenRows    int    `json:"frozenRows,omitzero"`
	FrozenColumns int    `json:"frozenColumns,omitzero"`
	Columns       sizes  `json:"columns,omitzero"`
	Rows          sizes  `json:"rows,omitzero"`
	// Merged are the ranges whose cells are one.
	Merged ranges `json:"merged,omitzero"`
	// Cells are strings, numbers and booleans, as if they were typed into an English sheet.
	Cells byCell[any] `json:"cells,omitzero"`
	// Arrays are formulas that fill a range.
	Arrays byRange[string] `json:"arrays,omitzero"`
	// Links lead to an address, a file as in a note, or #Sheet1!A1 for a place in this file.
	Links  byCell[string] `json:"links,omitzero"`
	Looks  Looks          `json:"looks,omitzero"`
	Rules  []members      `json:"rules,omitzero"`
	Filter members        `json:"filter,omitzero"`

	Rest map[string]jsontext.Value `json:",embed"`
}

var errFormat = errors.New("this file is not a sheet")

// Parse reads a file. Unlike the browser, it takes only what it understands completely, so
// that nothing gets lost when the file is written again.
func Parse(data []byte) (*File, error) {
	f := &File{}
	// A new one can be empty.
	if len(bytes.TrimSpace(data)) == 0 {
		return New("en", "UTC", "1"), nil
	}
	if err := json.Unmarshal(data, f); err != nil {
		return nil, fmt.Errorf("%w: %w", errFormat, err)
	}
	if f.Type != fileType || f.Version != 1 || len(f.Tabs) == 0 {
		return nil, errFormat
	}
	known := map[string]bool{}
	for _, t := range f.Tabs {
		if t == nil || t.Name == "" {
			return nil, errFormat
		}
		t.ID = cmp.Or(t.ID, t.Name)
		if known[t.ID] {
			return nil, errFormat
		}
		known[t.ID] = true
		for at, v := range t.Cells {
			switch v.(type) {
			case string, float64, bool:
			default:
				return nil, fmt.Errorf("%w: %s has no text, number, true or false", errFormat, at)
			}
		}
	}
	return f, nil
}

// New returns an empty sheet. The ID is that of its tab.
func New(locale, timezone, id string) *File {
	return &File{Type: fileType, Version: 1, Locale: locale, Timezone: timezone, Tabs: []*Tab{{ID: id, Name: "Sheet1"}}}
}

// Bytes returns the file as it is saved.
func (f *File) Bytes() ([]byte, error) {
	data, err := json.Marshal(f, json.Deterministic(true))
	if err != nil {
		return nil, err
	}
	out, err := pretty(nil, data, 1)
	return append(out, '\n'), err
}

// Tab finds one by its name. Without a name, it is the first one.
func (f *File) Tab(name string) *Tab {
	for _, t := range f.Tabs {
		if name == "" || strings.EqualFold(t.Name, name) {
			return t
		}
	}
	return nil
}

// Down to the cells, everything has a line of its own.
const ownLines = 4

func pretty(out []byte, value jsontext.Value, depth int) ([]byte, error) {
	kind := value.Kind()
	if depth > ownLines || kind != '{' && kind != '[' {
		return append(out, value...), nil
	}
	indent := "\n" + strings.Repeat("  ", depth)
	first := true
	next := func() {
		if !first {
			out = append(out, ',')
		}
		first = false
		out = append(out, indent...)
	}
	in := jsontext.NewDecoder(bytes.NewReader(value))
	_, err := in.ReadToken()
	out = append(out, value[0])
	for err == nil && in.PeekKind() != '}' && in.PeekKind() != ']' {
		var name, part jsontext.Value
		if kind == '{' {
			if name, err = in.ReadValue(); err != nil {
				break
			}
			name = name.Clone()
		}
		if part, err = in.ReadValue(); err != nil {
			break
		}
		// A look without anything says that a cell is plain in a column that isn't.
		if kind == '{' && depth < ownLines && (string(part) == "{}" || string(part) == "[]") {
			continue
		}
		next()
		if kind == '{' {
			out = append(append(out, name...), ": "...)
		}
		out, err = pretty(out, part.Clone(), depth+1)
	}
	out = append(append(out, indent[:len(indent)-2]...), value[len(value)-1])
	return out, err
}

// members is an object whose parts keep their order.
type members []member

type member struct {
	name  string
	value jsontext.Value
}

func (m members) get(name string) jsontext.Value {
	for _, one := range m {
		if one.name == name {
			return one.value
		}
	}
	return nil
}

func (m members) text(name string) (text string) {
	_ = json.Unmarshal(m.get(name), &text)
	return text
}

// set returns the object with another value.
func (m members) set(name string, value any) members {
	data, err := json.Marshal(value)
	if err != nil {
		return m
	}
	m = slices.Clone(m)
	for i := range m {
		if m[i].name == name {
			m[i].value = data
			return m
		}
	}
	return append(m, member{name, data})
}

func (m members) MarshalJSONTo(out *jsontext.Encoder) error {
	names := make([]string, len(m))
	for i, one := range m {
		names[i] = one.name
	}
	return writeObject(out, names, func(i int) any { return m[i].value })
}

func (m *members) UnmarshalJSONFrom(in *jsontext.Decoder) (err error) {
	*m, err = readObject(in)
	return err
}

// named is a part of the file that has a name.
type named struct{ members }

func writeObject(out *jsontext.Encoder, names []string, value func(int) any) error {
	if err := out.WriteToken(jsontext.BeginObject); err != nil {
		return err
	}
	for i, name := range names {
		if err := out.WriteToken(jsontext.String(name)); err != nil {
			return err
		}
		if err := json.MarshalEncode(out, value(i)); err != nil {
			return err
		}
	}
	return out.WriteToken(jsontext.EndObject)
}

func readObject(in *jsontext.Decoder) (found members, err error) {
	if kind := in.PeekKind(); kind != '{' {
		return nil, cmp.Or(in.SkipValue(), errFormat)
	}
	if _, err = in.ReadToken(); err != nil {
		return nil, err
	}
	for in.PeekKind() != '}' {
		name, err := in.ReadToken()
		if err != nil {
			return nil, err
		}
		one := member{name: name.String()}
		value, err := in.ReadValue()
		if err != nil {
			return nil, err
		}
		one.value = value.Clone()
		if err = one.value.Compact(); err != nil {
			return nil, err
		}
		found = append(found, one)
	}
	_, err = in.ReadToken()
	return found, err
}

// byCell is written in the order of the cells.
type byCell[T any] map[Cell]T

func (m byCell[T]) MarshalJSONTo(out *jsontext.Encoder) error {
	places := placesOf(m)
	names := make([]string, len(places))
	for i, at := range places {
		names[i] = at.String()
	}
	return writeObject(out, names, func(i int) any { return m[places[i]] })
}

type byRange[T any] map[Range]T

func (m byRange[T]) places() []Range {
	places := make([]Range, 0, len(m))
	for r := range m {
		places = append(places, r)
	}
	slices.SortFunc(places, func(a, b Range) int { return byPlace(a.first(), b.first()) })
	return places
}

func (m byRange[T]) MarshalJSONTo(out *jsontext.Encoder) error {
	places := m.places()
	names := make([]string, len(places))
	for i, r := range places {
		names[i] = r.String()
	}
	return writeObject(out, names, func(i int) any { return m[places[i]] })
}

// ranges are written as a list.
type ranges map[Range]bool

func (m ranges) MarshalJSONTo(out *jsontext.Encoder) error {
	return json.MarshalEncode(out, byRange[bool](m).places())
}

func (m *ranges) UnmarshalJSONFrom(in *jsontext.Decoder) error {
	var list []Range
	if err := json.UnmarshalDecode(in, &list); err != nil {
		return err
	}
	*m = ranges{}
	for _, r := range list {
		(*m)[r] = true
	}
	return nil
}

// size is that of rows or columns in pixels. One of 0 is the usual one.
type size struct {
	pixels float64
	hidden bool
}

type sizeParts struct {
	Size   float64 `json:"size,omitzero"`
	Hidden bool    `json:"hidden,omitzero"`
}

func (s size) MarshalJSONTo(out *jsontext.Encoder) error {
	if s.hidden {
		return json.MarshalEncode(out, sizeParts{s.pixels, true})
	}
	return json.MarshalEncode(out, s.pixels)
}

func (s *size) UnmarshalJSONFrom(in *jsontext.Decoder) error {
	*s = size{}
	if in.PeekKind() == '0' {
		if err := json.UnmarshalDecode(in, &s.pixels); err != nil {
			return err
		}
		s.hidden = s.pixels == 0
		return nil
	}
	var parts sizeParts
	err := json.UnmarshalDecode(in, &parts)
	*s = size{parts.Size, parts.Hidden}
	return err
}

// sizes has only the lines with a size of their own. Their names are 3, 3:5, C or C:E.
type sizes struct {
	lines[size]
	rows bool
}

func (s sizes) IsZero() bool { return len(s.lines) == 0 }

func (s sizes) MarshalJSONTo(out *jsontext.Encoder) error {
	all := slices.Clone(s.lines)
	line := columnName
	if s.rows {
		line = strconv.Itoa
		// JavaScript puts names that are numbers first.
		one := func(s span[size]) bool { return s.first == s.last }
		all = slices.Concat(slices.DeleteFunc(slices.Clone(all), func(s span[size]) bool { return !one(s) }), slices.DeleteFunc(all, one))
	}
	names := make([]string, len(all))
	for i, one := range all {
		names[i] = line(one.first)
		if one.last != one.first {
			names[i] += ":" + line(one.last)
		}
	}
	return writeObject(out, names, func(i int) any { return all[i].value })
}

func (s *sizes) UnmarshalJSONFrom(in *jsontext.Decoder) error {
	entries, err := readObject(in)
	if err != nil {
		return err
	}
	*s = sizes{}
	for _, one := range entries {
		if err := s.change(one); err != nil {
			return err
		}
	}
	return nil
}

// change sets the size of the lines with a name. null is the usual one.
func (s *sizes) change(one member) error {
	name := one.name
	if !strings.Contains(name, ":") {
		name += ":" + name
	}
	r, ok := ParseRange(name)
	if !ok || !r.isColumns() && !r.isRows() {
		return fmt.Errorf("%w: %q are no rows or columns", errFormat, one.name)
	}
	var to size
	if one.value.Kind() != 'n' {
		if err := json.Unmarshal(one.value, &to); err != nil {
			return err
		}
	}
	first, last := r.Left, r.Right
	if s.rows = r.isRows(); s.rows {
		first, last = r.Top, r.Bottom
	}
	s.lines = s.update(first, last, func(size) size { return to })
	return nil
}
