package tools

import (
	"context"
	"errors"
	"strings"
	"testing"

	"folio/internal/document"
	"folio/internal/document/doctest"
	"folio/internal/vault"
)

// aTree is a vault that has only names, each with its path as the ID.
type aTree struct {
	Files
	paths []string
}

func (f aTree) entry(path string) vault.Entry {
	kind := vault.KindFolder
	if vault.TextPath(path) || vault.FileKind(path) == vault.KindNote {
		kind = vault.FileKind(path)
	}
	return vault.Entry{ID: "id of " + path, Path: path, Kind: kind}
}

func (f aTree) Tree() (entries []vault.Entry, cursor int64) {
	for _, path := range f.paths {
		entries = append(entries, f.entry(path))
	}
	return entries, 1
}

func (f aTree) Lookup(id string) (vault.Entry, bool) {
	for _, path := range f.paths {
		if e := f.entry(path); e.ID == id {
			return e, true
		}
	}
	return vault.Entry{}, false
}

const (
	one = "\u00dcbungen"  // with one letter
	two = "U\u0308bungen" // with a separate mark
)

func TestPathsWithEitherFormOfAnAccent(t *testing.T) {
	for _, tc := range []struct {
		why   string
		paths []string
		ref   string
		want  string
	}{
		{"a file from a Mac", []string{two + ".md"}, one + ".md", two + ".md"},
		{"the other way around", []string{one + ".md"}, two + ".md", one + ".md"},
		{"a folder in one form and a file in the other", []string{two + "/" + one + ".md"}, one + "/" + two + ".md", two + "/" + one + ".md"},
		{"an exact match wins", []string{two + ".md", one + ".md"}, one + ".md", one + ".md"},
		{"an exact match beside the note wins over the other form", []string{"Trips/Main.md", two + ".md", "Trips/" + one + ".md"}, one + ".md", "Trips/" + one + ".md"},
		{"beside the note", []string{"Trips/Main.md", "Trips/" + two + ".md"}, one + ".md", "Trips/" + two + ".md"},
		{"as an address", []string{two + ".md"}, "%C3%9Cbungen.md", two + ".md"},
		{"several that look the same", []string{"e\u0302\u0323.md", "e\u0323\u0302.md"}, "\u1ec7.md", ""},
		{"case still matters", []string{two + ".md"}, "\u00fcbungen.md", ""},
	} {
		c := &Call{Files: aTree{paths: tc.paths}, Note: "id of Trips/Main.md"}
		if e, _ := c.entry(tc.ref); e.Path != tc.want {
			t.Errorf("%s: %q finds %q", tc.why, tc.ref, e.Path)
		}
	}
}

func TestAReferenceWithoutANameIsNoFolder(t *testing.T) {
	c := &Call{Files: aTree{paths: []string{"Trips", "Trips/2026", "Trips/2026/Main.md", "Trips/2026/Porto.md"}}, Note: "id of Trips/2026/Main.md"}
	for ref, want := range map[string]string{"": "", ".": "", "/": "", "./": "", "..": "", "./Porto.md": "Trips/2026/Porto.md", "../2026": "Trips/2026"} {
		if e, _ := c.entry(ref); e.Path != want {
			t.Errorf("%q finds %q", ref, e.Path)
		}
	}
}

func TestFoldersWithEitherFormOfAnAccent(t *testing.T) {
	c := &Call{Files: aTree{paths: []string{"Trips", "Trips/" + two, "Trips/" + two + "/A.md"}}}
	if got, err := c.folder("Trips/" + one); err != nil || got != "Trips/"+two {
		t.Error("to look in", got, err)
	}
	for name, want := range map[string]string{"": "", "/": "", "/Trips/": "Trips", "trips": "", "Trips/" + two + "/A.md": "", "../Trips": ""} {
		if got, err := c.folder(name); got != want || (err == nil) != (want != "" || strings.Trim(name, "/") == "") {
			t.Errorf("%q is %q: %v", name, got, err)
		}
	}
	if got, err := c.below("Gone"); err != nil || got != "Gone" {
		t.Error("a folder in the trash", got, err)
	}
	for to, want := range map[string]string{
		"Trips/" + one + "/B.md":     "Trips/" + two + "/B.md",
		"Trips/" + one + "/New/B.md": "Trips/" + two + "/New/B.md",
		// The new name itself stays as it is.
		"Trips/" + one + "/" + one + ".md": "Trips/" + two + "/" + one + ".md",
		one + "/B.md":                      one + "/B.md",
	} {
		if got, err := c.destination(to); err != nil || got != want {
			t.Errorf("%q goes to %q: %v", to, got, err)
		}
	}
	for _, wrong := range []string{"", "/", "/B.md", "../B.md", one + "//B.md"} {
		if got, err := c.destination(wrong); err == nil {
			t.Errorf("%q goes to %q", wrong, got)
		}
	}

	// A caller that is limited to a folder gets no further than before.
	c = &Call{Folder: "Trips/" + two, Files: Within(c.Files, "Trips/"+two)}
	if got, err := c.folder("Trips/" + one); err != nil || got != c.Folder {
		t.Error("its own folder", got, err)
	}
	if got, err := c.destination("Trips/" + one + "/B.md"); err != nil || got != c.Folder+"/B.md" {
		t.Error("in its folder", got, err)
	}
	for _, wrong := range []string{"Trips", "Trips/B.md", "Trips/" + one + "2/B.md"} {
		if got, err := c.destination(wrong); err == nil {
			t.Errorf("%q goes to %q", wrong, got)
		}
	}
}

func TestSearchToolSemanticOptIn(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	for i, n := range []struct{ id, path, text string }{
		{"lex", "Notes/Exact.md", "Attention layers #ml"},
		{"rel", "Notes/Concept.md", "Transformer self-focus #ml"},
		{"other", "Notes/Food.md", "Pasta sauce #cooking"},
	} {
		_, err := store.Apply(vault.Operation{
			Kind: vault.OpKindCreate, OpID: "op-" + n.id, DeviceID: "d", DeviceSequence: int64(i + 1),
			EntityID: n.id, Path: n.path, Text: n.text,
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	semCalls := 0
	store.SetSemanticSearch(func(_ context.Context, query, _ string) ([]vault.Hit, error) {
		semCalls++
		return []vault.Hit{
			{ID: "lex", Path: "Notes/Exact.md", Excerpt: "Attention layers", Semantic: true},
			{ID: "rel", Path: "Notes/Concept.md", Excerpt: "Transformer self-focus", Semantic: true},
			{ID: "other", Path: "Notes/Food.md", Excerpt: "Pasta sauce", Semantic: true},
		}, nil
	})

	call := &Call{Context: t.Context(), Files: store, Limits: Limits{Brief: true}}

	// Default search is purely lexical and does not invoke semantic search.
	out, err := search.run(call, []byte(`{"query":"attention"}`))
	if err != nil {
		t.Fatal(err)
	}
	if semCalls != 0 {
		t.Fatalf("expected 0 semantic calls by default, got %d", semCalls)
	}
	hits := out["hits"].([]any)
	if len(hits) != 1 || hits[0].(Fields)["path"] != "Notes/Exact.md" {
		t.Fatalf("unexpected lexical hits: %+v", hits)
	}

	// Opt-in semantic: true appends deduplicated semantic hits and respects tag filtering.
	out, err = search.run(call, []byte(`{"query":"attention","tag":"ml","semantic":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if semCalls != 1 {
		t.Fatalf("expected 1 semantic call with semantic=true, got %d", semCalls)
	}
	hits = out["hits"].([]any)
	if len(hits) != 2 {
		t.Fatalf("expected 2 hits (1 lexical + 1 tagged semantic), got %+v", hits)
	}
	if hits[0].(Fields)["path"] != "Notes/Exact.md" || hits[1].(Fields)["path"] != "Notes/Concept.md" || hits[1].(Fields)["semantic"] != true {
		t.Fatalf("unexpected opt-in semantic hits: %+v", hits)
	}
	if note, ok := out["note"]; ok {
		t.Errorf("a search that worked has the note %q", note)
	}

	// Without its provider, the model must not take the missing hits for a result.
	store.SetSemanticSearch(func(context.Context, string, string) ([]vault.Hit, error) {
		return nil, errors.New("The provider is away.")
	})
	out, err = search.run(call, []byte(`{"query":"attention","semantic":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if note, _ := out["note"].(string); len(out["hits"].([]any)) != 1 || !strings.Contains(note, "The provider is away.") {
		t.Errorf("a search for meaning that failed: %+v", out)
	}
}

func TestQuotesWithEitherFormOfAnAccent(t *testing.T) {
	const text = "Fu\u0308nf " + two + ", x\u0302 und fünf"
	c := &Call{Changes: unlimited{}}
	for _, tc := range []struct{ quote, want string }{
		{"Fünf " + one, "Fu\u0308nf " + two},
		{"und fu\u0308nf", "und fünf"},
		{two, two},
		// It would cut a letter from its mark.
		{one + ", x", ""},
		{"Funf", ""},
	} {
		at, _ := c.Locate(vault.Document{Text: text}, Quote{Text: tc.quote})
		if got := text[at.From:at.To]; got != tc.want {
			t.Errorf("%q finds %q", tc.quote, got)
		}
	}
	// Which of them is meant is not clear.
	if at, err := c.Locate(vault.Document{Text: "e\u0302\u0323, \u00ea\u0323"}, Quote{Text: "\u1ec7"}); err == nil {
		t.Error(at)
	}
}

func TestQuotesWithOtherMarks(t *testing.T) {
	const text = "A plant’s “main” root\u00a0– thick — grows down. „Ü“ \"Ü\" and ‘a’ or ’a‘. U\u0308ber “it”"
	c := &Call{Changes: unlimited{}}
	for quote, want := range map[string]string{
		"plant's \"main\" root - thick": "plant’s “main” root\u00a0– thick",
		"thick - grows":                 "thick — grows",
		"„main”":                        "“main”",
		// Exactly the same letters come first.
		"\"Ü\"":        "\"Ü\"",
		"Über \"it\"":  "U\u0308ber “it”",
		"plants":       "",
		"thick -grows": "",
		// Two places look like it, but are written differently.
		"'a'": "",
	} {
		at, _ := c.Locate(vault.Document{Text: text}, Quote{Text: quote})
		if got := text[at.From:at.To]; got != want {
			t.Errorf("%q finds %q", quote, got)
		}
	}
	if at, err := c.Locate(vault.Document{Text: "“a” and “a”"}, Quote{Text: "\"a\""}); err == nil {
		t.Error("one of two places", at)
	}
	second := 6
	if at, err := c.Locate(vault.Document{Text: "“a” and “a”"}, Quote{"\"a\"", &second}); err != nil || at.From != len("“a” and ") {
		t.Error("the second place", at, err)
	}
}

func TestWhatStaysKeepsItsMarks(t *testing.T) {
	for _, tc := range []struct{ found, quote, words, want string }{
		{"A plant’s “main” root – thick.", "A plant's \"main\" root - thick.", "A plant's \"main\" root - thick and long.", "A plant’s “main” root – thick and long."},
		{"“main”", "\"main\"", "\"other\"", "“other”"},
		{"“Yes.”", "\"Yes.\"", "\"Yes\"", "“Yes”"},
		{"1–5", "1-5", "1 - 5", "1 – 5"},
		// What closed a word doesn't open another one.
		{"“a” b", "\"a\" b", "a \"b\"", "a \"b\""},
		// The model wrote the marks as they are, so it means others.
		{"“main”", "“main”", "\"main\"", "\"main\""},
		{"plain", "plain", "‘new’", "‘new’"},
		{"“gone”", "\"gone\"", "", ""},
	} {
		if got := inPlaceOf(tc.found, tc.quote, tc.words); got != tc.want {
			t.Errorf("%q in place of %q is %q, want %q", tc.words, tc.found, got, tc.want)
		}
	}
}

func TestLinesWithEitherFormOfAnAccent(t *testing.T) {
	const line = "Fu\u0308nf U\u0308bungen"
	for _, tc := range []struct {
		pattern, flags, want string
	}{
		{one, "-F", two},
		{two, "-F", two},
		{"Ubungen", "", ""},
		{"[ÄÖÜ]b", "", "U\u0308b"},
		{"^fünf", "-i", "Fu\u0308nf"},
		{"[\u2126-\u212B]", "", ""}, // no range any more in the other form
	} {
		flags, err := flagsOf(tc.flags)
		if err != nil {
			t.Fatal(err)
		}
		re, err := flags.compile(tc.pattern)
		if err != nil {
			t.Fatal(err)
		}
		hits, err := (&grepper{flags: flags, re: re, ctx: t.Context()}).each(linesOf(line, true))
		if err != nil {
			t.Fatal(err)
		}
		got := ""
		if len(hits) > 0 {
			got = line[hits[0].matches[0].From:hits[0].matches[0].To]
		}
		if got != tc.want {
			t.Errorf("%q finds %q", tc.pattern, got)
		}
	}
}

func TestANewNameThatLooksLikeAnother(t *testing.T) {
	files := aTree{paths: []string{"Trips", "Trips/" + two + ".md", "Trips/" + two}}
	for _, tc := range []struct {
		name, own string
		free      bool
	}{
		{"Trips/" + one + ".md", "", false},
		{"Trips/" + one, "", false},
		{"Trips/" + one + "2.md", "", true},
		{one + ".md", "", true},
		// It gets its own name in another form.
		{"Trips/" + one + ".md", "id of Trips/" + two + ".md", true},
		{"Trips/" + two + ".md", "", false},
	} {
		if err := Free(files, tc.name, vault.FileKind(tc.name), tc.own); (err == nil) != tc.free {
			t.Errorf("%q: %v", tc.name, err)
		}
	}
}

// read_asset takes the number of a slide, but a Word file is one long text for it.
func TestAFoundPlaceInADocumentCanBeRead(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	store.SetDocumentExtractor(document.Supported, document.ExtractSections)
	for i, f := range []struct {
		id, path string
		data     []byte
	}{{"deck", "Deck.pptx", doctest.PPTX("Talk")}, {"grant", "Grant.docx", doctest.DOCX("Draft")}} {
		op := vault.Operation{Kind: vault.OpKindAsset, OpID: "op-" + f.id, DeviceID: "d", DeviceSequence: int64(i + 1), EntityID: f.id, Path: f.path, Data: f.data}
		if _, err := store.Apply(op); err != nil {
			t.Fatal(err)
		}
	}
	store.IndexPDFsNow(t.Context())
	call := &Call{Context: t.Context(), Files: store, Limits: Limits{Brief: true}}
	for query, hasPage := range map[string]bool{"phonon": true, "independent folds": false} {
		out, err := search.run(call, []byte(`{"query":"`+query+`"}`))
		if err != nil {
			t.Fatal(err)
		}
		hits := out["hits"].([]any)
		if len(hits) != 1 {
			t.Fatalf("%s: %+v", query, hits)
		}
		if _, ok := hits[0].(Fields)["page"]; ok != hasPage {
			t.Errorf("%s: %+v", query, hits[0])
		}
	}
}
