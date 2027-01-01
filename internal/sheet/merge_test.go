package sheet

import (
	"strings"
	"testing"
)

// tab is a file with one tab that has these parts.
func tab(parts string) string {
	return `{"type":"folio-sheet","version":1,"tabs":[{"id":"a","name":"Trip",` + parts + `}]}`
}

func TestMerge(t *testing.T) {
	const both = "Combined both sheets; kept one version of what both changed"
	for _, test := range []struct{ name, base, current, incoming, want, summary string }{
		{
			"different cells, looks, links and sizes",
			tab(`"cells":{"A1":1,"B1":2,"C1":3}`),
			tab(`"columns":{"A":100},"cells":{"A1":10,"B1":2,"C1":3},"looks":{"A1:B1":{"bold":true}}`),
			tab(`"columns":{"B":50},"cells":{"A1":1,"C1":30,"D1":4},"links":{"D1":"[[Kyoto]]"},"looks":{"C1":{"bold":true}}`),
			tab(`"columns":{"A":100,"B":50},"cells":{"A1":10,"C1":30,"D1":4},"links":{"D1":"[[Kyoto]]"},"looks":{"A1:C1":{"bold":true}}`),
			"",
		},
		{
			"the same cell",
			tab(`"cells":{"A1":1,"B1":2,"C1":3}`), tab(`"cells":{"A1":"old","C1":4}`), tab(`"cells":{"A1":"new","B1":5}`),
			tab(`"cells":{"A1":"new","B1":5,"C1":4}`), both,
		},
		{
			"a cell in a column that gets another look",
			tab(`"looks":{"B:C":{"bold":true},"B2":{"italic":true}}`),
			tab(`"looks":{"B:C":{"bold":true,"fill":"#eeeeee"},"B2":{"italic":true,"fill":"#eeeeee"}}`),
			tab(`"looks":{"B:C":{"bold":true}}`),
			tab(`"looks":{"B:C":{"bold":true,"fill":"#eeeeee"}}`), "",
		},
		{
			"rows that moved only in one version",
			tab(`"layout":"1","cells":{"A1":1,"A2":2}`), tab(`"layout":"1","cells":{"A1":1,"A2":2}`), tab(`"layout":"2","cells":{"A1":1,"A3":2}`),
			tab(`"layout":"2","cells":{"A1":1,"A3":2}`), "",
		},
		{
			"rows that moved while someone typed",
			tab(`"layout":"1","cells":{"A1":1,"A2":2}`), tab(`"layout":"1","cells":{"A1":1,"A2":3}`), tab(`"layout":"2","cells":{"A1":1,"A3":2}`),
			tab(`"layout":"2","cells":{"A1":1,"A3":2}`), both,
		},
	} {
		got, summary := Merge([]byte(test.base), []byte(test.current), []byte(test.incoming), true)
		if want := print(t, parse(t, test.want)); string(got) != want || summary != test.summary {
			t.Errorf("%s: %q\ngot  %s\nwant %s", test.name, summary, got, want)
		}
		// The other way around is the same, except for who is the later one.
		if got, _ := Merge([]byte(test.base), []byte(test.incoming), []byte(test.current), false); string(got) != print(t, parse(t, test.want)) {
			t.Errorf("%s: another result when the earlier one comes later\n%s", test.name, got)
		}
	}
}

func TestMergeTabs(t *testing.T) {
	file := func(tabs string) []byte {
		return []byte(`{"type":"folio-sheet","version":1,"tabs":[` + tabs + `]}`)
	}
	base := file(`{"id":"a","name":"A"},{"id":"b","name":"B","cells":{"A1":1}},{"id":"c","name":"C"}`)
	// One renames a tab, adds one and deletes another. The other types into the one that is gone,
	// and adds one with the same name.
	current := file(`{"id":"a","name":"Trip"},{"id":"c","name":"C"},{"id":"d","name":"Costs"}`)
	incoming := file(`{"id":"a","name":"A","cells":{"A1":2}},{"id":"b","name":"B","cells":{"A1":3}},{"id":"e","name":"costs"}`)
	got, summary := Merge(base, current, incoming, true)
	want := file(`{"id":"a","name":"Trip","cells":{"A1":2}},{"id":"b","name":"B","cells":{"A1":3}},{"id":"e","name":"costs"},{"id":"d","name":"Costs 2"}`)
	same(t, string(got), print(t, parse(t, string(want))))
	if !strings.Contains(summary, "both") {
		t.Errorf("says %q", summary)
	}
	if got, _ := Merge(base, []byte("no sheet"), incoming, true); got != nil {
		t.Error("merged what is no sheet")
	}
}
