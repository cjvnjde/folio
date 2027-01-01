package tools

import (
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"strconv"
	"strings"
	"time"

	"folio/internal/links"
	"folio/internal/sheet"
	"folio/internal/vault"
)

// A sheet is a spreadsheet in a file of its own. The server has the engine of the app, so
// these tools need no browser. The file has only what someone typed: internal/sheet.

const aboutFormulas = "In cells, a list is a formula with its value and how that looks: [formula, value, text]. Without a formula, one of another cell fills it."

// sheetSource finds the other sheets that formulas name.
func (c *Call) sheetSource() sheet.Source {
	tree, _ := c.Files.Tree()
	paths, entries := map[string]string{}, map[string]vault.Entry{}
	for _, e := range tree {
		if !e.Deleted {
			paths[e.ID], entries[e.ID] = e.Path, e
		}
	}
	index := links.NewIndex(paths)
	return func(from, name string) (string, []byte, bool) {
		for _, name := range []string{name, name + sheet.Ext} {
			e, ok := entries[index.Named(from, name)]
			if !ok || !sheet.Is(e.Path) {
				continue
			}
			f, _, err := c.Files.Asset(e.ID)
			if err != nil {
				return "", nil, false
			}
			defer f.Close()
			data, err := io.ReadAll(io.LimitReader(f, vault.MaxNoteBytes))
			return e.Path, data, err == nil
		}
		return "", nil, false
	}
}

func (c *Call) calculate(path string, f *sheet.File) (map[string]map[sheet.Cell]sheet.Result, error) {
	if c.Sheets == nil {
		return nil, problem("unavailable", "Sheets can't be calculated here.")
	}
	ctx := c.Context
	if ctx == nil {
		ctx = context.Background()
	}
	found, err := c.Sheets.Calculate(ctx, path, f, c.sheetSource())
	if err != nil {
		return nil, problem("unavailable", "The sheet could not be calculated: "+err.Error()+".")
	}
	return found, nil
}

// readSheet describes one tab of a sheet, or a range of it.
func (c *Call) readSheet(path string, data []byte, in xlsxArgs, skip int, out Fields) error {
	f, err := sheet.Parse(data)
	if err != nil {
		return problem("unsupported", "This is no sheet that Folio knows: "+err.Error()+". Read it as text with lines: true.")
	}
	results, err := c.calculate(path, f)
	if err != nil {
		return err
	}
	tab := f.Tab(in.Sheet)
	if n, err := strconv.Atoi(in.Sheet); tab == nil && err == nil && n > 0 && n <= len(f.Tabs) {
		tab = f.Tabs[n-1]
	}
	tabs := []Fields{}
	for _, t := range f.Tabs {
		tabs = append(tabs, Fields{"name": t.Name, "cells": sheet.Used(t, results[t.ID])})
	}
	if out["tabs"] = tabs; tab == nil {
		return &Problem{Code: "not_found", Message: "There is no such tab.", Details: Fields{"tabs": tabs}}
	}
	r, _ := sheet.ParseRange("A:XFD")
	if in.Range != "" {
		var ok bool
		if r, ok = sheet.ParseRange(in.Range); !ok {
			return problem("invalid_arguments", "range is like A1:F50, A:C or 3:9.")
		}
	}
	view, err := tab.Look(r, results[tab.ID], skip, cmp.Or(c.Limits.Read, textPart))
	if err != nil {
		return err
	}
	if out["tab"] = view.Tab; view.Next > 0 {
		out["nextOffset"] = view.Next
		out["note"] = "Send the same sheet and range with nextOffset."
	}
	if view.Formulas {
		out["about"] = aboutFormulas
	}
	return nil
}

var editSheetSchema = SchemaOf(`{
  "type":"object","additionalProperties":false,
  "properties":{
    "id":{"type":"string","description":"A sheet that exists: its ID or path."},
    "name":{"type":"string","description":"Only for a new sheet: a short title that becomes its file name, such as Trip budget."},
    "note":{"type":"string","description":"Only for a new sheet: ID or path of the note that will show it. By default the page that the owner has open."},
    "tabs":{"type":"object","description":"What changes, by the name of the tab. Cells that have something are replaced, so a new row between others needs insert too: {\"Costs\":{\"insert\":[\"6:6\"],\"cells\":{\"A6\":[[\"Bus\",20]]}}}. A new name adds a tab, and null deletes one.","additionalProperties":{"type":["object","null"]}},
    "names":{"type":"object","description":"Names for places that formulas use.","additionalProperties":{"type":["string","null"]}}
  }
}`)

type editSheetArgs struct {
	ID   string         `json:"id,omitempty"`
	Name string         `json:"name,omitempty"`
	Note string         `json:"note,omitempty"`
	Tabs jsontext.Value `json:"tabs,omitempty"`

	Names jsontext.Value `json:"names,omitempty"`
}

// So many results come back at most after a change.
const mostResults, mostErrors, mostReplaced = 100, 20, 40

const aboutReplaced = "replaced is what these cells had before. If some of it should have stayed, put it back now, and make room for new rows with insert."

var editSheet = DefineWith(Tool{
	Name:        "edit_sheet",
	Description: "Write into a sheet, format it or change its tabs, rows and columns. Load the topic sheets of guide before your first call. Give the id of one that exists, or the name of a new one. After an error nothing of the call was done. Returns what the formulas give and all errors in the sheet: correct mistakes with another call. A new sheet needs the returned embed on a line of its own in a note, or nobody finds it.",
	Activity:    "Writing into a sheet…", Did: "Edited", Needs: []Scope{Write, Read}, Changes: true,
}, editSheetSchema, func(c *Call, in editSheetArgs) (Fields, error) {
	if (in.ID == "") == (in.Name == "") {
		return nil, problem("invalid_arguments", "Give either the id of a sheet, or the name of a new one.")
	}
	if c.Sheets == nil {
		return nil, problem("unavailable", "Sheets can't be changed here.")
	}
	target, name, note := Target{in.ID, TextInPlace}, "", vault.Document{}
	if in.Name != "" {
		var err error
		if name, note, err = c.newAsset(in.Name, sheet.Ext, in.Note); err != nil {
			return nil, err
		}
		target = newFile
	}
	var (
		f       *sheet.File
		changed sheet.Changed
		path    string
	)
	out, err := c.change("edit_sheet", in, target, func(ch *Change) error {
		var err error
		ids := func(name string) string { return newID(name, ch.OpID) }
		if name != "" {
			if err := c.unused(name, "sheet"); err != nil {
				return err
			}
			path = name
			f = sheet.New("en", "UTC", ids("tab")[:8])
			f.Locale, f.Timezone = c.sheetPlace()
		} else if path = ch.Before.Path; !sheet.Is(path) {
			return problem("not_found", "This is not a sheet. The file of one ends in "+sheet.Ext+".")
		} else if f, err = sheet.Parse([]byte(ch.Before.Text)); err != nil {
			return problem("unsupported", "This is no sheet that Folio knows: "+err.Error()+". Look at its text with read_asset and lines: true.")
		}
		if len(in.Tabs) > 0 {
			changed, err = c.Sheets.Change(c.Context, f, in.Tabs, ids)
		}
		if err == nil && len(in.Names) > 0 {
			err = c.Sheets.Name(c.Context, f, in.Names)
		}
		if err != nil {
			if wrong, ok := errors.AsType[sheet.WrongError](err); ok {
				return problem("invalid_arguments", wrong.Error())
			}
			return problem("unavailable", "The sheet could not be changed: "+err.Error()+".")
		}
		// The first tab of a new sheet is there for those who have none.
		if first := f.Tabs[0]; name != "" && len(f.Tabs) > 1 && changed[first.ID] == nil {
			f.Tabs = f.Tabs[1:]
		}
		data, err := f.Bytes()
		if err != nil {
			return err
		}
		if name == "" {
			if err := c.edit(ch, lineEdits(ch.Before.Text, string(data))...); err != nil {
				return err
			}
		} else if len(data) > vault.MaxNoteBytes {
			return problem("too_large", "The file would be too long.")
		} else {
			ch.EntityID = newID("asset", ch.OpID)
		}
		ch.Kind, ch.Path, ch.Data, ch.Text = vault.OpKindAsset, path, data, ""
		return nil
	})
	if err != nil {
		return nil, err
	}
	if name != "" {
		out["embed"] = "!" + strings.Replace(links.Markdown(note.Path, name), sheet.Ext+"](", "](", 1)
	}
	if f == nil {
		return out, nil // The same call was made before.
	}
	// The change is made, so a problem here is no reason to say that it isn't.
	results, err := c.calculate(path, f)
	if err != nil {
		out["note"] = err.Error()
		return out, nil
	}
	return out, c.tellResults(f, changed, results, out)
})

// tellResults adds what the formulas give that someone wrote, what was there before, and every
// error.
func (c *Call) tellResults(f *sheet.File, changed sheet.Changed, results map[string]map[sheet.Cell]sheet.Result, out Fields) error {
	given, failed := map[string]jsontext.Value{}, map[string]string{}
	replaced := Fields{}
	left := 0
	for _, t := range f.Tabs {
		for at, was := range changed[t.ID] {
			if now := t.Cells[at]; was != nil && now != nil && was != now && len(replaced) < mostReplaced {
				replaced[t.Name+"!"+at.String()] = was
			}
		}
		for at, r := range results[t.ID] {
			name := t.Name + "!" + at.String()
			if r.Failed && len(failed) < mostErrors {
				failed[name] = r.Text
			}
			list, isFormula := t.Told(at, r).([]any)
			if _, written := changed[t.ID][at]; !isFormula || !written {
				continue
			}
			if len(given) == mostResults {
				left++
				continue
			}
			data, err := json.Marshal(list[1:])
			if err != nil {
				return err
			}
			given[name] = data
		}
	}
	if len(given) > 0 {
		out["results"] = given
	}
	if left > 0 {
		out["moreResults"] = left
	}
	if len(failed) > 0 {
		out["errors"] = failed
	}
	if len(replaced) > 0 {
		out["replaced"], out["about"] = replaced, aboutReplaced
	}
	return nil
}

// sheetPlace are the language and the time zone of a new sheet: those of the sheet that
// someone changed last, as the server doesn't know those of the browser.
func (c *Call) sheetPlace() (locale, zone string) {
	tree, _ := c.Files.Tree()
	var last vault.Entry
	for _, e := range tree {
		if !e.Deleted && sheet.Is(e.Path) && e.EditedAt.After(last.EditedAt) {
			last = e
		}
	}
	locale, zone = "en", "UTC"
	// Those of the schedules, if the owner gave the server one.
	if name := time.Local.String(); name != "Local" {
		zone = name
	}
	if last.ID == "" {
		return locale, zone
	}
	f, _, err := c.Files.Asset(last.ID)
	if err != nil {
		return locale, zone
	}
	defer f.Close()
	var known struct {
		Locale   string `json:"locale"`
		Timezone string `json:"timezone"`
	}
	_ = json.UnmarshalRead(io.LimitReader(f, vault.MaxNoteBytes), &known)
	return cmp.Or(known.Locale, locale), cmp.Or(known.Timezone, zone)
}
