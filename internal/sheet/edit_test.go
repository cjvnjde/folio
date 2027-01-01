package sheet

import (
	"encoding/json/jsontext"
	"strings"
	"testing"
)

func newID(name string) string { return strings.ReplaceAll(name, " ", "-") + "--------" }

func TestChange(t *testing.T) {
	file := func(tabs string) string {
		return `{"type":"folio-sheet","version":1,"names":[{"name":"total","formula":"Trip!$B$4"}],"tabs":[` + tabs + `]}`
	}
	trip := `{"id":"a","name":"Trip","merged":["A1:B1"],"cells":{"A1":"Trip","A2":"Flight","B2":100,"A3":"Hotel","B3":50,"B4":"=SUM(B2:B3)"},
		"links":{"A3":"[[Hotel]]"},"looks":{"C:C":{"italic":true},"A1":{"bold":true},"B2:B3":{"format":"0.00"}},
		"rules":[{"range":"B2:B3","type":"CellIs","operator":"GreaterThan","formula":"$B$4","stop_if_true":false,"look":{"bold":true}},{"range":"A2:A3","type":"DataBar","min":null,"max":null,"positive_color":"#00FF00","negative_color":"#FF0000","is_gradient":false,"show_value":true}]}`
	for _, test := range []struct{ name, before, tabs, want string }{
		{
			"cells, one by one, in lists and in ranges",
			file(trip),
			`{"trip":{"cells":{"A2":null,"B3":"2027-05-07","D1:D3":"=B1*2","E1":[["x",1],[true,null]],"H1":["y",2],"J1:J2":[3,4]}}}`,
			file(strings.NewReplacer(`"A2":"Flight",`, ``, `"B3":50`, `"B3":"2027-05-07","D1":"=B1*2","D2":"=B2*2","D3":"=B3*2","E1":"x","F1":1,"H1":"y","I1":2,"J1":3,"E2":true,"J2":4`).Replace(trip)),
		},
		{
			"looks add up, also where a row crosses a column",
			file(trip),
			`{"Trip":{"looks":{"A1:B2":{"fill":"#eeeeee"},"3:3":{"bold":true},"B3":{"format":null}},"columns":{"A":200},"rows":{"2":40},"frozenRows":1}}`,
			file(strings.NewReplacer(
				`"merged"`, `"frozenRows":1,"columns":{"A":200},"rows":{"2":40},"merged"`,
				`"A1":{"bold":true},"B2:B3":{"format":"0.00"}`,
				`"3:3":{"bold":true},"A1":{"bold":true,"fill":"#eeeeee"},"B1":{"fill":"#eeeeee"},"A2":{"fill":"#eeeeee"},"B2":{"format":"0.00","fill":"#eeeeee"}`,
			).Replace(trip)),
		},
		{
			"formulas, rules and names follow rows that move",
			file(trip + `,{"id":"b","name":"Other","cells":{"A1":"=Trip!B4"}}`),
			`{"Trip":{"insert":["3:4"],"cells":{"B3":25}}}`,
			strings.NewReplacer(`$B$4"}]`, `$B$6"}]`).Replace(file(strings.NewReplacer(
				`"name":"Trip",`, `"name":"Trip","layout":"layout-a",`, `"A3":"Hotel","B3":50,"B4":"=SUM(B2:B3)"`, `"B3":25,"A5":"Hotel","B5":50,"B6":"=SUM(B2:B5)"`,
				`"links":{"A3"`, `"links":{"A5"`, `"B2:B3":{`, `"B2:B5":{`, `"range":"B2:B3"`, `"range":"B2:B5"`, `"$B$4"`, `"$B$6"`, `"range":"A2:A3"`, `"range":"A2:A5"`,
			).Replace(trip) + `,{"id":"b","name":"Other","cells":{"A1":"=Trip!B6"}}`)),
		},
		{
			"a tab gets another name, and others come and go",
			file(trip + `,{"id":"b","name":"Other","cells":{"A1":"=Trip!B4"}},{"id":"c","name":"Old"}`),
			`{"Trip":{"name":"My trip"},"Old":null,"New":{"cells":{"A1":"='My trip'!B4"}}}`,
			strings.Replace(file(strings.Replace(trip, `"name":"Trip"`, `"name":"My trip"`, 1)+`,{"id":"b","name":"Other","cells":{"A1":"='My trip'!B4"}},{"id":"tab-New-","name":"New","cells":{"A1":"='My trip'!B4"}}`),
				`"Trip!$B$4"`, `"'My trip'!$B$4"`, 1),
		},
		{
			"columns go",
			file(trip), `{"Trip":{"delete":["A:A"]}}`,
			strings.NewReplacer(`Trip!$B$4`, `Trip!$A$4`).Replace(file(`{"id":"a","name":"Trip","layout":"layout-a","cells":{"A2":100,"A3":50,"A4":"=SUM(A2:A3)"},
				"looks":{"B:B":{"italic":true},"A2:A3":{"format":"0.00"}},
				"rules":[{"range":"A2:A3","type":"CellIs","operator":"GreaterThan","formula":"$A$4","stop_if_true":false,"look":{"bold":true}}]}`)),
		},
	} {
		f := parse(t, test.before)
		if _, err := engine.Change(t.Context(), f, jsontext.Value(test.tabs), newID); err != nil {
			t.Errorf("%s: %v", test.name, err)
			continue
		}
		t.Run(test.name, func(t *testing.T) { same(t, print(t, f), print(t, parse(t, test.want))) })
	}
}

func TestChangeTellsWhatIsWrong(t *testing.T) {
	for tabs, want := range map[string]string{
		`[]`:                                   "name of each tab",
		`{"Nope":null}`:                        "no tab Nope",
		`{"Trip":null}`:                        "needs a tab",
		`{"Trip":{"cell":{"A1":1}}}`:           "there is no cell",
		`{"Trip":{"cells":{"A0":1}}}`:          "A0",
		`{"Trip":{"cells":{"A1":{"b":1}}}}`:    "A1 takes",
		`{"Trip":{"insert":["A1:B2"]}}`:        "whole rows",
		`{"Trip":{"looks":{"A1":{"b":1}}}}`:    "there is no b",
		`{"Trip":{"looks":{"A1":"bold"}}}`:     "look of A1",
		`{"Trip":{"name":"a/b"}}`:              "name of a tab",
		`{"Trip":{"cells":{"XFD1":[[1,2]]}}}`:  "over the end",
		`{"Trip":{"cells":{"A1:B1":[1,2,3]}}}`: "more than fits",
		`{"Trip":{"cells":{"A1":[[1],2]}}}`:    "list for each row",
	} {
		_, err := engine.Change(t.Context(), parse(t, tab(`"cells":{"A1":1}`)), jsontext.Value(tabs), newID)
		if _, ok := err.(WrongError); !ok || !strings.Contains(err.Error(), want) {
			t.Errorf("%s says %v, and not %q", tabs, err, want)
		}
	}
}

func TestImportrange(t *testing.T) {
	files := map[string]string{
		"Costs.sheet": tab(`"cells":{"A1":"Flight","B1":1.5,"B2":"=B1*2","C1":"=IMPORTRANGE(\"Trip\",\"A1\")"}`),
	}
	find := func(from, name string) (string, []byte, bool) {
		text, ok := files[name+".sheet"]
		return name + ".sheet", []byte(text), ok
	}
	f := parse(t, tab(`"cells":{"A1":"=SUM(IMPORTRANGE(\"Costs\",\"Trip!B1:B2\"))","A2":"=IMPORTRANGE(A3,\"A1\")","A3":"Costs","A4":"=IMPORTRANGE(\"Gone\",\"A1\")"}`))
	found, err := engine.Calculate(t.Context(), "Trip.sheet", f, find)
	if err != nil {
		t.Fatal(err)
	}
	cells := found["a"]
	if got := cells[Cell{1, 1}].Value; got != 4.5 {
		t.Errorf("the sum is %v", got)
	}
	if got := cells[Cell{2, 1}].Value; got != "Flight" {
		t.Errorf("the name is %v", got)
	}
	if got := cells[Cell{4, 1}]; !got.Failed {
		t.Errorf("a missing file gives %v", got)
	}
}
