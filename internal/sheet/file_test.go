package sheet

import (
	"encoding/json/v2"
	"os"
	"reflect"
	"strings"
	"testing"
)

// web/src/editor/sheet/example.test.ts reads the same files: both sides have to write the
// same bytes, and to get the same results.
func example(t *testing.T) string {
	t.Helper()
	data, err := os.ReadFile("../../web/src/editor/sheet/example.sheet")
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func parse(t *testing.T, text string) *File {
	t.Helper()
	f, err := Parse([]byte(text))
	if err != nil {
		t.Fatal(err)
	}
	return f
}

func print(t *testing.T, f *File) string {
	t.Helper()
	data, err := f.Bytes()
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestFileStaysTheSame(t *testing.T) {
	text := example(t)
	same(t, print(t, parse(t, text)), text)
}

// same shows the first line that differs.
func same(t *testing.T, got, want string) {
	t.Helper()
	a, b := strings.Split(got, "\n"), strings.Split(want, "\n")
	for i := range max(len(a), len(b)) {
		if i >= len(a) || i >= len(b) || a[i] != b[i] {
			t.Fatalf("line %d differs\ngot  %s\nwant %s", i+1, at(a, i), at(b, i))
		}
	}
}

func at(lines []string, i int) string {
	if i < len(lines) {
		return lines[i]
	}
	return "(nothing)"
}

func TestResultsAreThoseOfTheBrowser(t *testing.T) {
	data, err := os.ReadFile("../../web/src/editor/sheet/example.cells.json")
	if err != nil {
		t.Fatal(err)
	}
	var want map[string][]any
	if err := json.Unmarshal(data, &want); err != nil {
		t.Fatal(err)
	}
	f := parse(t, example(t))
	found, err := engine.Calculate(t.Context(), "example.sheet", f, nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, want := range want {
		tab, cell, _ := strings.Cut(name, "!")
		r, _ := ParseRange(cell)
		got := found[f.Tab(tab).ID][r.first()]
		if !reflect.DeepEqual([]any{got.Value, got.Text}, want) {
			t.Errorf("%s gives %#v, want %#v", name, got, want)
		}
	}
}

func TestParseRefusesWhatItWouldLose(t *testing.T) {
	for _, text := range []string{
		`{}`, `[]`, `{"type":"folio-sheet","version":2,"tabs":[{"id":"a","name":"A"}]}`,
		`{"type":"folio-sheet","version":1,"tabs":[]}`,
		`{"type":"folio-sheet","version":1,"tabs":[{"id":"a","name":"A","cells":{"A0":1}}]}`,
		`{"type":"folio-sheet","version":1,"tabs":[{"id":"a","name":"A","cells":{"A1":[1]}}]}`,
		`{"type":"folio-sheet","version":1,"tabs":[{"id":"a","name":"A"},{"id":"a","name":"B"}]}`,
		`{"type":"folio-sheet","version":1,"tabs":[{"id":"a","name":"A","looks":{"A1:ZZ99999":{"bold":true}}}]}`,
	} {
		if _, err := Parse([]byte(text)); err == nil {
			t.Errorf("took %s", text)
		}
	}
	// What a newer version adds stays there.
	text := `{"type":"folio-sheet","version":1,"tabs":[{"id":"a","name":"A","new":{"x":1}}],"later":[1]}`
	if got := print(t, parse(t, text)); !strings.Contains(got, `"new"`) || !strings.Contains(got, `"later"`) {
		t.Error(got)
	}
}

func TestRanges(t *testing.T) {
	for _, name := range []string{"A1", "XFD1048576", "A1:C3", "B:D", "3:5", "AA10:AB11"} {
		if r, ok := ParseRange(name); !ok || r.String() != name {
			t.Errorf("%s is read as %v", name, r)
		}
	}
	if r, _ := ParseRange("$b$2:a1"); r.String() != "A1:B2" {
		t.Error(r)
	}
	for _, name := range []string{"", "A", "5", "A1:B", "XFE1", "A1048577", "A1:B2:C3", "Sheet1!A1"} {
		if r, ok := ParseRange(name); ok {
			t.Errorf("%s is read as %v", name, r)
		}
	}
}

func TestNumbersThatAreTimes(t *testing.T) {
	for _, test := range []struct {
		number float64
		format string
		want   any
	}{
		{46149, "yyyy-mm-dd", "2026-05-07"},
		{46149.5, "d mmm", "2026-05-07 12:00"},
		{0.5, "hh:mm", "12:00"},
		{1.5, "[h]:mm", 1.5},
		// A date stays one where only its time shows.
		{46149, "hh:mm", "2026-05-07"},
		{46149, "0.00", 46149.0},
	} {
		if got := numberValue(test.number, test.format); got != test.want {
			t.Errorf("%v as %s is %v, want %v", test.number, test.format, got, test.want)
		}
	}
}
