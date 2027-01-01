package ai

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"folio/internal/sheet"
	"folio/internal/sheet/sheettest"
	"folio/internal/vault"
)

func TestSheetsInAChat(t *testing.T) {
	steps := []string{
		`guide {"topic":"sheets"}`,
		`edit_sheet {"id":"Costs.sheet","tabs":{"Sheet1":{"cells":{"B3":"=SUM(B1:B2)"}}}}`,
		`edit_sheet {"name":"Plan","tabs":{"Days":{"cells":{"A1":"=IMPORTRANGE(\"../Costs\",\"Sheet1!B3\")"}}}}`,
		`edit_sheet {"id":"assets/Plan.sheet","tabs":{"Days":{"cells":{"A2":"=A1*2"}}}}`,
		`read_asset {"id":"assets/Plan.sheet"}`,
		`failing: edit_sheet {"id":"Main.md","tabs":{}}`,
		`patch_note {"id":"Main.md","edits":[{"expectedText":"two","replacement":"two\n\n![Plan](assets/Plan.sheet)"}]}`,
	}
	play := script(t, steps...)
	var (
		s     *Service
		store *vault.Store
		mux   http.Handler
		typed string
	)
	s, store, mux = fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		if last := in.Messages[len(in.Messages)-1].Content; strings.Contains(last, "=A1*2") {
			if !strings.Contains(last, `["=A1*2",600]`) {
				t.Error("does not read its own changes of both sheets:", last)
			}
			// The owner writes something else at the same time.
			changedByOwner(t, store, vault.Operation{Kind: vault.OpKindAsset, EntityID: "costs", Path: "Costs.sheet", Data: []byte(typed)})
		}
		play(w, r, in)
	})
	s.sheets, s.takeTimeout = sheettest.Engine(), time.Millisecond
	costs := sheet.New("de", "Europe/Berlin", "one")
	if _, err := s.sheets.Change(t.Context(), costs, []byte(`{"Sheet1":{"cells":{"A1":"Flight","B1":200,"B2":100}}}`), nil); err != nil {
		t.Fatal(err)
	}
	before, err := costs.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	addAsset(t, store, "costs", "Costs.sheet", before)
	typed = strings.Replace(string(before), `"A1": "Flight"`, `"A1": "Night train"`, 1)

	_, final := runEvents(t, mux, snapshot("sheets", "one two"))
	if final.Error != "" {
		t.Fatal(final.Error)
	}
	var made, edited *VaultAction
	for i, a := range final.Actions {
		switch a.Kind {
		case ChangeKindCreateFile:
			made = &final.Actions[i]
		case ChangeKindEditFile:
			edited = &final.Actions[i]
		}
	}
	if len(final.Actions) != 2 || made == nil || edited == nil || made.Path != "assets/Plan.sheet" || edited.Path != "Costs.sheet" {
		t.Fatalf("%+v", final.Actions)
	}
	if f, err := sheet.Parse([]byte(*made.Text)); err != nil || f.Locale != "de" || f.Timezone != "Europe/Berlin" || len(f.Tabs) != 1 || f.Tabs[0].Cells[sheet.Cell{Row: 2, Column: 1}] != "=A1*2" {
		t.Error(*made.Text, err)
	}
	eventually(t, "nothing was saved", func() bool { return outcomes(t, s, "sheets") != OutcomePending })
	if got := outcomes(t, s, "sheets"); got != OutcomeApplied {
		t.Fatal(got)
	}
	if got := string(contentOf(t, store, "assets/Plan.sheet")); got != *made.Text {
		t.Error(got)
	}
	got := string(contentOf(t, store, "Costs.sheet"))
	if !strings.Contains(got, `"A1": "Night train"`) || !strings.Contains(got, `"B3": "=SUM(B1:B2)"`) {
		t.Error(got)
	}
}

func TestATaskWritesASheetInItsFolder(t *testing.T) {
	steps := []string{
		`guide {"topic":"sheets"}`,
		`failing: edit_sheet {"id":"Costs.sheet","tabs":{"Sheet1":{"cells":{"A1":1}}}}`,
		`failing: edit_sheet {"name":"Plan","note":"Main.md","tabs":{}}`,
		`failing: duplicate_file {"sourceId":"Journal/Log.sheet","path":"Journal/Copy.sheet"}`,
		`failing: trash {"id":"Journal/Log.sheet"}`,
		`edit_sheet {"id":"Journal/Log.sheet","tabs":{"Sheet1":{"cells":{"A2":"=A1+1"}}}}`,
		`create_note {"path":"Journal/Day.md","text":"![Day](assets/Day.sheet)"}`,
		`edit_sheet {"name":"Day","note":"Journal/Day.md","tabs":{"Sheet1":{"cells":{"A1":"done"}}}}`,
	}
	s, store, mux, now := taskFixture(t, strings.Replace(taskText, "Today.md", "Journal", 1), script(t, steps...))
	s.sheets = sheettest.Engine()
	empty, err := sheet.New("en", "UTC", "one").Bytes()
	if err != nil {
		t.Fatal(err)
	}
	addAsset(t, store, "costs", "Costs.sheet", empty)
	addAsset(t, store, "log", "Journal/Log.sheet", empty)
	turnOn(t, mux)
	*now = now.Add(24 * time.Hour)
	due(t, s)
	if last := seen(t, mux).Last; last == nil || last.Failed || len(last.Pages) != 1 {
		t.Fatalf("%+v", last)
	}
	for path, want := range map[string]string{"Journal/Log.sheet": `"A2": "=A1+1"`, "Journal/assets/Day.sheet": `"A1": "done"`, "Costs.sheet": `"name": "Sheet1"`} {
		if got := string(contentOf(t, store, path)); !strings.Contains(got, want) {
			t.Errorf("%s: %s", path, got)
		}
	}
}
