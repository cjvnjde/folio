package bridge

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"folio/internal/sheet/sheettest"
)

func TestAnAgentWorksWithASheet(t *testing.T) {
	w := newWorkspace(t, func(c *Config) { c.Sheets = sheettest.Engine() })
	client := w.client(t, "editor")
	same := func(got any, want string) {
		t.Helper()
		var parsed any
		data, err := json.Marshal(got)
		if err != nil || json.Unmarshal(data, &got) != nil || json.Unmarshal([]byte(want), &parsed) != nil {
			t.Fatal(err, want)
		}
		if !reflect.DeepEqual(got, parsed) {
			t.Errorf("got %s\nwant %s", data, want)
		}
	}
	note := call(t, client, "create_note", changing(0, "note", fields{"path": "Shared/Trip.md", "text": "# Trip\n"}), "")
	tabs := fields{"Costs": fields{
		"cells":      fields{"A1": [][]any{{"Item", "Price"}, {"Flight", 189.5}, {"Hotel", 412}}, "B4": "=SUM(B2:B3)", "C2:C3": "=B2*fee"},
		"looks":      fields{"A1:B1": fields{"bold": true}, "B:B": fields{"format": "0.00"}},
		"frozenRows": 1,
	}}
	first := changing(0, "new", fields{"name": "Trip costs", "note": note["id"], "tabs": tabs, "names": fields{"fee": "=Costs!$B$5"}})
	made := call(t, client, "edit_sheet", first, "")
	if made["embed"] != "![Trip costs](assets/Trip%20costs.sheet)" {
		t.Error(made["embed"])
	}
	same(made["results"], `{"Costs!B4":[601.5,"601.50"],"Costs!C2":[0],"Costs!C3":[0]}`)
	if again := call(t, client, "edit_sheet", first, ""); again["id"] != made["id"] {
		t.Error("the same call made another sheet", again)
	}

	edited := call(t, client, "edit_sheet", changing(made["revision"], "fee", fields{"id": made["id"], "tabs": fields{"Costs": fields{
		"insert": []string{"1:1"}, "cells": fields{"A1": "Costs", "B6": 0.1, "D1": "=1/0", "A5": "=\"Sum\""}, "merged": []string{"A1:B1"},
	}}}), "")
	same(edited["results"], `{"Costs!A5":["Sum"],"Costs!D1":["#DIV/0!"]}`)
	same(edited["errors"], `{"Costs!D1":"#DIV/0!"}`)
	if edited["replaced"] != nil || edited["about"] != nil {
		t.Error("nothing was in these cells after the insert", edited)
	}

	seen := call(t, client, "read_asset", fields{"id": "Shared/assets/Trip costs.sheet", "range": "A1:C5"}, "")
	same(seen["tabs"], `[{"name":"Costs","cells":"A1:D6"}]`)
	same(seen["tab"], `{"name":"Costs","frozenRows":1,"merged":["A1:B1"],
		"cells":{"A1":"Costs","A2":"Item","B2":"Price","A3":"Flight","B3":189.5,"C3":["=B3*fee",18.95],"A4":"Hotel","B4":412,"C4":["=B4*fee",41.2],"A5":["=\"Sum\"","Sum"],"B5":["=SUM(B3:B4)",601.5,"601.50"]},
		"looks":{"B:B":{"format":"0.00"},"A2":{"bold":true},"B2":{"bold":true,"format":"0.00"}}}`)
	if seen["about"] == nil || seen["text"] != nil {
		t.Error(seen)
	}
	for _, as := range []string{"raw", "lines"} {
		if text := call(t, client, "read_asset", fields{"id": made["id"], as: true}, "")["text"].(string); !strings.Contains(text, `"B5": "=SUM(B3:B4)"`) {
			t.Error(as, text)
		}
	}

	// Another sheet reads from it by its name.
	other := call(t, client, "edit_sheet", changing(0, "other", fields{"name": "Year", "note": note["id"], "tabs": fields{"Sums": fields{"cells": fields{"A1": `=IMPORTRANGE("Trip costs","Costs!B5")`}}}}), "")
	same(other["results"], `{"Sums!A1":[601.5]}`)

	// What was in the cells comes back, so that nobody loses it unnoticed.
	edited = call(t, client, "edit_sheet", changing(edited["revision"], "over", fields{"id": made["id"], "tabs": fields{"Costs": fields{
		"cells": fields{"A4": [][]any{{"Train", 412}}, "B5": "=SUM(B2:B4)", "A9": "New", "D1": nil},
	}}}), "")
	same(edited["results"], `{"Costs!B5":[601.5,"601.50"]}`)
	same(edited["replaced"], `{"Costs!A4":"Hotel","Costs!B5":"=SUM(B3:B4)"}`)
	if edited["about"] == nil {
		t.Error(edited)
	}

	revision := edited["revision"]
	for name, args := range map[string]fields{
		"a wrong place":    {"id": made["id"], "tabs": fields{"Costs": fields{"cells": fields{"A": fields{}}}}},
		"a wrong property": {"id": made["id"], "tabs": fields{"Costs": fields{"looks": fields{"A1": fields{"colour": "red"}}}}},
		"a wrong name":     {"id": made["id"], "names": fields{"A1": "Costs!$A$1"}},
		"two targets":      {"id": made["id"], "name": "Third", "tabs": fields{}},
	} {
		if out := call(t, client, "edit_sheet", changing(revision, name, args), "invalid_arguments"); out["message"] == "" {
			t.Error(name)
		}
	}
	call(t, client, "edit_sheet", changing(0, "taken", fields{"name": "Year", "note": note["id"], "tabs": fields{}}), "exists")
	call(t, client, "patch_note", changing(revision, "broken", fields{"id": made["id"], "edits": []fields{{"expectedText": `"type"`, "replacement": `type`}}}), "invalid_arguments")
	if now := call(t, client, "read_asset", fields{"id": made["id"], "sheet": "Nope"}, "not_found"); now["tabs"] == nil {
		t.Error(now)
	}
}
