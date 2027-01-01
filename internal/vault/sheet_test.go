package vault

import (
	"strings"
	"testing"
)

// sheetFile is a sheet with one tab, which has these parts.
func sheetFile(parts string) []byte {
	return []byte(`{"type":"folio-sheet","version":1,"tabs":[{"id":"one","name":"Costs",` + parts + `}]}`)
}

func TestSheetsMergeByCell(t *testing.T) {
	s := testStore(t, t.TempDir())
	save := func(device string, hour int, base int64, cells string) Receipt {
		o := op("budget", "asset", device, hour, base)
		o.Path, o.Data = "Budget.sheet", sheetFile(`"cells":`+cells)
		return apply(t, s, o)
	}
	first := save("A", 1, 0, `{"A1":"Flight","B1":1}`)
	save("A", 2, first.Revision, `{"A1":"Train","B1":1}`)
	save("B", 3, first.Revision, `{"A1":"Flight","B1":2,"B2":"=B1*2"}`)
	got := content(t, s, "budget")
	for _, want := range []string{`"A1": "Train"`, `"B1": 2`, `"B2": "=B1*2"`} {
		if !strings.Contains(got, want) {
			t.Errorf("no %s in %s", want, got)
		}
	}
}

func TestLinksInSheetsFollowMoves(t *testing.T) {
	s := testStore(t, t.TempDir())
	create(t, s, "kyoto", "Trips/Kyoto.md", "text")
	save := func(id, path string, data []byte) {
		o := op(id, "asset", "A", 1, 0)
		o.Path, o.Data = path, data
		apply(t, s, o)
	}
	save("receipt", "Trips/assets/receipt.pdf", []byte("%PDF"))
	save("rates", "Trips/assets/Rates.sheet", sheetFile(`"cells":{"A1":1.1}`))
	save("plain", "Plain.sheet", sheetFile(`"cells":{"A1":"Kyoto"}`))
	save("budget", "Trips/assets/Budget.sheet", sheetFile(`"cells":{"A1":"Kyoto","B1":"=IMPORTRANGE(\"Rates\",\"A1\")*2","C1":"=importrange(\"Rates.sheet\", \"A1\")"},`+
		`"links":{"A1":"[[Kyoto#Day 1|there]]","A2":"[[receipt.pdf]]","A3":"https://example.com/[[Kyoto]]","A4":"[[Nowhere]]"}`))
	plain, _ := s.Lookup("plain")

	move := func(id, path string, hour int) {
		t.Helper()
		e, _ := s.Lookup(id)
		o := op(id, "move", "A", hour, e.Revision)
		o.Path = path
		apply(t, s, o)
	}
	expect := func(parts ...string) {
		t.Helper()
		got := content(t, s, "budget")
		for _, want := range parts {
			if !strings.Contains(got, want) {
				t.Errorf("no %s in %s", want, got)
			}
		}
	}
	move("kyoto", "Trips/Japan & more.md", 2)
	move("receipt", "Trips/assets/hotel.pdf", 3)
	move("rates", "Trips/assets/Rates of \"May\".sheet", 4)
	expect(`"A1": "[[Japan & more#Day 1|there]]"`, `"A2": "[[hotel.pdf]]"`, `"A3": "https://example.com/[[Kyoto]]"`, `"A4": "[[Nowhere]]"`,
		`"A1": "Kyoto"`, `"B1": "=IMPORTRANGE(\"Rates of \"\"May\"\"\",\"A1\")*2"`, `"C1": "=importrange(\"Rates of \"\"May\"\".sheet\", \"A1\")"`)

	// An edit from before the moves keeps the new links.
	e, _ := s.Lookup("budget")
	late := op("budget", "asset", "B", 5, 1)
	late.Path, late.Data = e.Path, sheetFile(`"cells":{"A1":"Kyoto","B1":"=IMPORTRANGE(\"Rates\",\"A1\")*2","C1":"new"},"links":{"A1":"[[Kyoto#Day 1|there]]","A2":"[[receipt.pdf]]"}`)
	apply(t, s, late)
	expect(`[[Japan & more#Day 1|there]]`, `"C1": "new"`, `Rates of`)

	if now, _ := s.Lookup("plain"); now.Revision != plain.Revision {
		t.Error("a sheet without links changed")
	}
}
