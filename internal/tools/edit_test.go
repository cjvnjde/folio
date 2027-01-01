package tools

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"strings"
	"testing"

	"folio/internal/offset"
	"folio/internal/vault"
)

func TestBlockEnd(t *testing.T) {
	for _, c := range []struct {
		text string
		at   int
		want string // the text up to the end
	}{
		{"Hello world\r\nSecond line\r\n\r\nNext", 5, "Hello world\r\nSecond line"},
		{"One", 1, "One"},
		{"One\n", 3, "One"},
		{"# Title\nText\n\nMore", 3, "# Title"},
		{"#tag first\nText\n\nMore", 3, "#tag first\nText"},
		{"| a |\n| - |\n| 1 |\n\nAfter", 2, "| a |\n| - |\n| 1 |"},
		{"- a\n- b\n", 1, "- a\n- b"},
		{"One\n   \nTwo", 0, "One"},
		{"```sh\nmake a\n\nmake b\n```\n\nDone", 9, "```sh\nmake a\n\nmake b\n```"},
		{"~~~\n```\n\nb\n~~~~\nDone", 5, "~~~\n```\n\nb\n~~~~"},
		{"```\na\n```\n\nOne\n\nTwo", 12, "```\na\n```\n\nOne"},
		{"```\na\n\nb\n", 4, "```\na\n\nb"},
	} {
		if got := c.text[:blockEnd(c.text, c.at)]; got != c.want {
			t.Errorf("blockEnd(%q, %d) ends after %q, want %q", c.text, c.at, got, c.want)
		}
	}
}

func TestTopOfANote(t *testing.T) {
	for text, want := range map[string]string{
		"":                                     "PICTURE",
		"One\n\nTwo":                           "PICTURE\n\nOne\n\nTwo",
		"\n# Title\nOne":                       "\n# Title\n\nPICTURE\n\nOne",
		"# Title":                              "# Title\n\nPICTURE",
		"#tag\n":                               "PICTURE\n\n#tag\n",
		"---\r\ntags: a\r\n---\r\nOne\r\n":     "---\r\ntags: a\r\n---\r\n\r\nPICTURE\r\n\r\nOne\r\n",
		"---\ntags: a\n---\n\n## Title\n\nOne": "---\ntags: a\n---\n\n## Title\n\nPICTURE\n\nOne",
	} {
		at := top(text)
		if got := text[:at] + paragraph(text, at, "PICTURE") + text[at:]; got != want {
			t.Errorf("%q became %q", text, got)
		}
	}
}

func TestPartOfATextEndsWithWholeCharactersAndLineBreaks(t *testing.T) {
	for text, want := range map[string]string{
		"line\r":        "line",
		"line\r\n":      "line\r\n",
		"caf\xc3":       "caf",
		"snow \xe2\x98": "snow ",
		"all of it":     "all of it",
	} {
		if got := wholeText(text); got != want {
			t.Errorf("wholeText(%q) = %q, want %q", text, got, want)
		}
	}
}

// The picture is not made here, so that nothing else brings the decoder along.
func TestPreviewReadsPNG(t *testing.T) {
	png, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Preview(bytes.NewReader(png)); err != nil {
		t.Error(err)
	}
}

type scopedChanges struct {
	Changes
	spans []Span
}

func (s scopedChanges) Editable(string) []Span { return s.spans }

func TestLocateAmbiguousMatchHints(t *testing.T) {
	// Include emoji (2 UTF-16 units) and CRLF to verify exact UTF-16 from offsets.
	text := "🚀 Header\r\n| A | — |\r\n| B | — |\r\n| C | — |\r\n| D | — |\r\n| E | — |\r\n| F | — |\r\n"
	c := &Call{Changes: unlimited{}}
	_, err := c.Locate(vault.Document{Text: text}, Quote{Text: "| — |"})
	p, ok := AsProblem(err)
	if !ok || p.Code != "text_mismatch" || !strings.Contains(p.Message, "more than once") {
		t.Fatalf("unexpected error: %v", err)
	}
	matches, ok := p.Details["matches"].([]matchHint)
	if !ok || len(matches) != maxMatchHints {
		t.Fatalf("expected %d match hints, got %#v", maxMatchHints, p.Details["matches"])
	}
	if p.Details["totalMatches"] != 6 {
		t.Fatalf("expected totalMatches=6, got %v", p.Details["totalMatches"])
	}
	if matches[0].Line != 2 || matches[1].Line != 3 || !strings.Contains(matches[1].Context, "| B | — |") {
		t.Fatalf("unexpected match hints: %+v", matches)
	}
	// Passing the returned UTF-16 from offset must immediately resolve the exact 3rd row.
	from := matches[2].From
	got, err := c.Locate(vault.Document{Text: text}, Quote{Text: "| — |", From: &from})
	if err != nil {
		t.Fatalf("Locate with hinted from=%d failed: %v", from, err)
	}
	if want := strings.Index(text, "| C | — |") + len("| C "); got.From != want {
		t.Fatalf("got byte offset %d, want %d", got.From, want)
	}
}

func TestLocateFromPastMatchHintsEarlier(t *testing.T) {
	text := "alpha\nbeta\ngamma\n"
	c := &Call{Changes: unlimited{}}
	late := offset.UTF16("alpha\nbeta\n")
	_, err := c.Locate(vault.Document{Text: text}, Quote{Text: "alpha", From: &late})
	p, ok := AsProblem(err)
	if !ok || p.Code != "text_mismatch" {
		t.Fatalf("unexpected error: %v", err)
	}
	matches, ok := p.Details["matches"].([]matchHint)
	if !ok || len(matches) != 1 || matches[0].Line != 1 || matches[0].From != 0 {
		t.Fatalf("expected earlier match hint at line 1 from 0, got %+v", p.Details)
	}
}

func TestLocateClosestSnippetRecovery(t *testing.T) {
	doc := vault.Document{Text: strings.Join([]string{
		"# Study Notes",
		"",
		"  - Level 1",
		"    - Level 2 item with exact spacing",
		"",
		"$$",
		`\begin{aligned}`,
		`  \mathcal{L}(\theta) &= \sum_{i=1}^{N} (y_i - \hat{y}_i)^2 \\`,
		`  \nabla_\theta \mathcal{L} &= -2 \sum_{i=1}^{N} (y_i - \hat{y}_i) x_i`,
		`\end{aligned}`,
		"$$",
		"",
		strings.Repeat("Background filler prose about unrelated experiments. ", 12) +
			"The ablation study reported an RMSE of 0.412 on the held-out benchmark. " +
			strings.Repeat("More trailing discussion of future directions. ", 12),
	}, "\n")}
	c := &Call{Changes: unlimited{}}

	t.Run("indentation drift", func(t *testing.T) {
		_, err := c.Locate(doc, Quote{Text: "  - Level 1\n  - Level 2 item with exact spacing"})
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("unexpected err: %v", err)
		}
		closest, ok := p.Details["closest"].(*closestHint)
		if !ok || closest == nil || closest.Line != 3 || !strings.Contains(closest.Text, "    - Level 2 item with exact spacing") {
			t.Fatalf("bad closest hint: %+v", p.Details)
		}
	})

	t.Run("latex multiline typo", func(t *testing.T) {
		query := "\\begin{aligned}\n  \\mathcal{L}(\\theta) &= \\sum_{i=1}^{n} (y_i - \\hat{y}_i)^2 \\\\\n  \\nabla_\\theta \\mathcal{L} &= -2 \\sum_{i=1}^{N} (y_i - \\hat{y}_i) x_i\n\\end{aligned}"
		_, err := c.Locate(doc, Quote{Text: query})
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("unexpected err: %v", err)
		}
		closest, ok := p.Details["closest"].(*closestHint)
		if !ok || closest == nil || closest.Line != 7 || !strings.Contains(closest.Text, `\sum_{i=1}^{N}`) {
			t.Fatalf("bad closest hint: %+v", p.Details)
		}
	})

	t.Run("typo inside long prose paragraph stays bounded", func(t *testing.T) {
		_, err := c.Locate(doc, Quote{Text: "The ablation study reported an RMSE of 0.419 on the held-out benchmrk."})
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("unexpected err: %v", err)
		}
		closest, ok := p.Details["closest"].(*closestHint)
		if !ok || closest == nil || closest.Line != 13 || len(closest.Text) > maxClosestBytes || !strings.Contains(closest.Text, "0.412") {
			t.Fatalf("bad closest hint: %+v", closest)
		}
	})

	t.Run("unrelated missing text has no noisy closest", func(t *testing.T) {
		_, err := c.Locate(doc, Quote{Text: "quantum zephyr flamingo"})
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("unexpected err: %v", err)
		}
		if _, has := p.Details["closest"]; has {
			t.Fatalf("expected no closest for unrelated text, got %+v", p.Details["closest"])
		}
	})
}

func TestLocateDiagnosticsRespectSelectionScope(t *testing.T) {
	text := "SECRET TOP LINE\nvisible selected row\nvisible selected row\nSECRET BOTTOM LINE\n"
	start := strings.Index(text, "visible")
	end := strings.Index(text, "\nSECRET BOTTOM")
	c := &Call{Changes: scopedChanges{spans: []Span{{start, end}}}}

	// Typo of secret text outside selection must never leak secret text in closest.
	_, err := c.Locate(vault.Document{Text: text}, Quote{Text: "SECRET TOP LNE"})
	p, ok := AsProblem(err)
	if !ok || p.Code != "text_mismatch" {
		t.Fatalf("unexpected err: %v", err)
	}
	if closest, _ := p.Details["closest"].(*closestHint); closest != nil && strings.Contains(closest.Text, "SECRET") {
		t.Fatalf("leaked text outside selection: %+v", closest)
	}

	// Exact text outside selection returns out_of_scope.
	if _, err := c.Locate(vault.Document{Text: text}, Quote{Text: "SECRET TOP LINE"}); err != errOutside {
		t.Fatalf("expected errOutside, got %v", err)
	}

	// Duplicates inside selection return hints scoped inside selection only.
	_, err = c.Locate(vault.Document{Text: text}, Quote{Text: "visible"})
	p, ok = AsProblem(err)
	if !ok || p.Code != "text_mismatch" {
		t.Fatalf("unexpected err: %v", err)
	}
	matches, _ := p.Details["matches"].([]matchHint)
	if len(matches) != 2 || matches[0].Line != 2 || matches[1].Line != 3 {
		t.Fatalf("unexpected scoped matches: %+v", matches)
	}
}

func TestFormatAndStripAnchoredRoundTrip(t *testing.T) {
	cases := []string{
		"",
		"single line",
		"single line\n",
		"\n",
		"one\ntwo\nthree",
		"one\r\ntwo\r\nthree\r\n",
		"mixed\r\nline\nendings\r\n",
		"🚀 emoji\n日本語\n1#a7|literal anchor text in note\n",
		"\ufeffTrail;Km\r\nPeneda;12\r\n",
	}
	for _, raw := range cases {
		formatted := FormatAnchored(raw, 0, len(raw))
		got, ok := StripAnchored(formatted)
		if !ok || got != raw {
			t.Errorf("round-trip failed for %q -> %q -> (%q, %v)", raw, formatted, got, ok)
		}
	}
	if _, ok := StripAnchored("not anchored\nline 2\n"); ok {
		t.Error("expected StripAnchored to reject unanchored text")
	}
}

// memChanges is a minimal in-memory Changes implementation for testing patch_note directly.
type memChanges struct {
	doc   vault.Document
	spans []Span
}

func (m *memChanges) Begin(_ string, _ any, _ Target) (*Change, Fields, error) {
	return &Change{Before: m.doc}, nil, nil
}

func (m *memChanges) Apply(ch *Change) (Fields, error) {
	if ch.Kind == vault.OpKindAsset {
		m.doc.Text = string(ch.Data)
	} else {
		m.doc.Text = ch.Text
	}
	return Fields{"path": m.doc.Path}, nil
}

func (m *memChanges) Editable(string) []Span                { return m.spans }
func (m *memChanges) Look(CanvasCall) (CanvasResult, error) { return CanvasResult{}, nil }
func (m *memChanges) Draw(*Change, CanvasEdit) (CanvasResult, Fields, error) {
	return CanvasResult{}, nil, nil
}

func runPatch(t *testing.T, doc vault.Document, spans []Span, argsJSON string) (string, error) {
	t.Helper()
	mc := &memChanges{doc: doc, spans: spans}
	c := &Call{Changes: mc}
	_, err := patchNote.Run(c, []byte(argsJSON))
	return mc.doc.Text, err
}

func TestPatchNoteLineHashAnchors(t *testing.T) {
	const base = "# Data\r\n| Model | Score |\r\n| --- | --- |\r\n| A | — |\r\n| B | — |\r\n| C | — |\r\n"
	lines := splitDocLines(base)
	anchor := func(n int) string {
		tagged, _, _ := strings.Cut(FormatAnchored(base, lines[n-1].start, lines[n-1].end), "|")
		return tagged
	}
	doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Data.md", Kind: vault.KindNote}, Text: base}

	t.Run("replace single repeated row and preserve CRLF", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(5)+`","replacement":"| B | 0.91 |"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := strings.Replace(base, "| B | — |", "| B | 0.91 |", 1)
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("replace multi-line range with trailing newline in replacement", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(4)+`","end":"`+anchor(6)+`","replacement":"| X | 1.0 |\n"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "# Data\r\n| Model | Score |\r\n| --- | --- |\r\n| X | 1.0 |\r\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("delete multi-line range cleanly", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(4)+`","end":"`+anchor(5)+`","replacement":""}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "# Data\r\n| Model | Score |\r\n| --- | --- |\r\n| C | — |\r\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("insert after line without re-emitting anchor line", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"`+anchor(6)+`","replacement":"| D | 0.88 |"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := base + "| D | 0.88 |\r\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("insert at top with after 0", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"0","replacement":"---"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "---\r\n" + base
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("leaked anchor prefixes in replacement are stripped", func(t *testing.T) {
		leaked := anchor(4) + "|| A | 0.99 |\n" + anchor(5) + "|| B | 0.95 |"
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(4)+`","end":"`+anchor(5)+`","replacement":`+`"`+strings.ReplaceAll(leaked, "\n", `\n`)+`"`+`}]}`)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(got, "#") && strings.Contains(got, anchor(4)+"|") {
			t.Fatalf("leaked anchor into saved note: %q", got)
		}
		if !strings.Contains(got, "| A | 0.99 |\r\n| B | 0.95 |\r\n") {
			t.Fatalf("unexpected content: %q", got)
		}
	})

	t.Run("stale anchor returns nearby lines and movedTo", func(t *testing.T) {
		shifted := "Extra top 1\r\nExtra top 2\r\n" + base
		shiftedDoc := vault.Document{Entry: doc.Entry, Text: shifted}
		_, err := runPatch(t, shiftedDoc, nil, `{"id":"n1","edits":[{"start":"`+anchor(5)+`","replacement":"| B | 0.91 |"}]}`)
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("expected text_mismatch, got %v", err)
		}
		moved, _ := p.Details["movedTo"].([]string)
		if len(moved) == 0 || !strings.HasPrefix(moved[0], "7#") {
			t.Fatalf("expected movedTo 7#.., got %+v", p.Details)
		}
		if nearby, _ := p.Details["nearby"].(string); !strings.Contains(nearby, "| B | — |") {
			t.Fatalf("expected nearby context, got %+v", p.Details)
		}
	})

	t.Run("selection scope enforced for anchors and recovery", func(t *testing.T) {
		selStart := lines[3].start // line 4
		selEnd := lines[4].bodyEnd // line 5 without trailing CRLF
		// Inside selection succeeds.
		got, err := runPatch(t, doc, []Span{{selStart, selEnd}}, `{"id":"n1","edits":[{"start":"`+anchor(4)+`","end":"`+anchor(5)+`","replacement":"| A | 1 |\n| B | 2 |"}]}`)
		if err != nil {
			t.Fatalf("in-selection edit failed: %v", err)
		}
		if !strings.Contains(got, "| A | 1 |\r\n| B | 2 |\r\n| C | — |\r\n") {
			t.Fatalf("unexpected result: %q", got)
		}
		// Outside selection is rejected.
		if _, err := runPatch(t, doc, []Span{{selStart, selEnd}}, `{"id":"n1","edits":[{"start":"`+anchor(2)+`","replacement":"x"}]}`); err != errOutside {
			t.Fatalf("expected errOutside, got %v", err)
		}
		// After on last selected line whose CRLF is outside selection still works inside selection.
		got, err = runPatch(t, doc, []Span{{selStart, selEnd}}, `{"id":"n1","edits":[{"after":"`+anchor(5)+`","replacement":"| B2 | 3 |"}]}`)
		if err != nil {
			t.Fatalf("in-selection after failed: %v", err)
		}
		if !strings.Contains(got, "| B | — |\r\n| B2 | 3 |\r\n| C | — |\r\n") {
			t.Fatalf("unexpected after result: %q", got)
		}
	})

	t.Run("shifted multi-line range fails loudly and never deletes a different section", func(t *testing.T) {
		shifted := "Top 1\r\nTop 2\r\nTop 3\r\n" + base
		sdoc := vault.Document{Entry: doc.Entry, Text: shifted}
		// Lines 4..6 in base shifted to lines 7..9 — must NOT relocate silently.
		got, err := runPatch(t, sdoc, nil, `{"id":"n1","edits":[{"start":"`+anchor(4)+`","end":"`+anchor(6)+`","replacement":"| Replaced | 1.0 |"}]}`)
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("expected shifted multi-line range rejection, got %v (text=%q)", err, got)
		}
		if got != shifted {
			t.Fatalf("note should be untouched after rejected shift")
		}
		if moved, _ := p.Details["movedTo"].([]string); len(moved) == 0 || !strings.HasPrefix(moved[0], "7#") {
			t.Fatalf("expected movedTo hint at line 7, got %+v", p.Details)
		}

		// Reproducing repeated delete with repeated headings/rules: deleting section 1 once
		// shifts section 2 into a unique matching shift; repeating the delete MUST fail loudly.
		note := "## Section\nFirst unique body\n---\n## Section\nSecond body\n---\nKeep me\n"
		nLines := splitDocLines(note)
		s1Start := "1#" + nLines[0].hash
		s1End := "3#" + nLines[2].hash
		mc := &memChanges{doc: vault.Document{Entry: doc.Entry, Text: note}}
		c := &Call{Changes: mc}
		delArgs := `{"id":"n1","edits":[{"start":"` + s1Start + `","end":"` + s1End + `","replacement":""}]}`
		if _, err := patchNote.Run(c, []byte(delArgs)); err != nil {
			t.Fatalf("first delete failed: %v", err)
		}
		afterFirst := mc.doc.Text
		if afterFirst != "## Section\nSecond body\n---\nKeep me\n" {
			t.Fatalf("unexpected text after first delete: %q", afterFirst)
		}
		// Now add 1 line above so "## Section".."---" shifts uniquely to lines 2..4 — repeating
		// the stale anchor 1..3 must still fail loudly instead of silently deleting Section 2.
		mc.doc.Text = "Header\n" + afterFirst
		beforeSecond := mc.doc.Text
		if _, err := patchNote.Run(c, []byte(delArgs)); err == nil {
			t.Fatalf("expected stale repeated delete to fail loudly, instead got %q", mc.doc.Text)
		}
		if mc.doc.Text != beforeSecond {
			t.Fatalf("stale repeated delete modified the note: %q", mc.doc.Text)
		}
	})

	t.Run("start with expectedText scopes inline edit to verified line", func(t *testing.T) {
		// Repeated "| — |" appears on lines 4, 5, 6; scoping with start: line 5 edits ONLY line 5.
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(5)+`","expectedText":"—","replacement":"0.91"}]}`)
		if err != nil {
			t.Fatalf("anchored expectedText failed: %v", err)
		}
		want := strings.Replace(base, "| B | — |", "| B | 0.91 |", 1)
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
		// Empty expectedText alongside start or after is tolerated.
		got, err = runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(5)+`","expectedText":"","replacement":"| B | 0.92 |"}]}`)
		if err != nil || !strings.Contains(got, "| B | 0.92 |") {
			t.Fatalf("empty expectedText tolerance failed: %v %q", err, got)
		}
		// Identical start and after is tolerated as after.
		got, err = runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+anchor(6)+`","after":"`+anchor(6)+`","replacement":"| D | 0.88 |"}]}`)
		if err != nil || !strings.HasSuffix(got, "| C | — |\r\n| D | 0.88 |\r\n") {
			t.Fatalf("identical start/after tolerance failed: %v %q", err, got)
		}
	})

	t.Run("BOM preserved on CSV text asset", func(t *testing.T) {
		csv := "\ufeffTrail;Km\r\nPeneda;12\r\n"
		csvLines := splitDocLines(csv)
		a1 := "1#" + csvLines[0].hash
		assetDoc := vault.Document{Entry: vault.Entry{ID: "a1", Path: "trails.csv", Kind: vault.KindAsset}, Text: csv}
		got, err := runPatch(t, assetDoc, nil, `{"id":"a1","edits":[{"start":"`+a1+`","replacement":"Name;Km"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		if got != "\ufeffName;Km\r\nPeneda;12\r\n" {
			t.Fatalf("BOM lost or mangled: %q", got)
		}
	})
}

func (library) Folds(string) (map[string]bool, error)       { return nil, nil }
func (library) EntrySizes(string) ([]vault.KeptSize, error) { return nil, nil }

func TestReadAssetWithLinesAndOutlineLineRanges(t *testing.T) {
	csv := "\ufeffTrail;Km\r\nPeneda;12\r\nPico;9\r\nGeres;7\r\n"
	note := "# Intro\n\nBody.\n\n## Methods\n\nStep 1.\n\n### Sub\n\nDetail.\n\n## End\n\nDone.\n"
	c := &Call{
		Files:  library{texts: map[string]string{"trails.csv": csv, "Paper.md": note}},
		Limits: Limits{Read: 24},
	}

	// Paginated read_asset with lines: true aligns to whole lines and preserves 1-based numbering.
	var joined strings.Builder
	var off int64
	chunks := 0
	for {
		chunks++
		args := `{"id":"trails.csv","lines":true`
		if off > 0 {
			args += `,"offset":` + formatInt64(off)
		}
		args += `}`
		res, err := readAsset.Run(c, []byte(args))
		if err != nil {
			t.Fatal(err)
		}
		joined.WriteString(res["text"].(string))
		n, has := res["nextOffset"].(int64)
		if !has {
			break
		}
		off = n
	}
	if chunks < 2 {
		t.Fatalf("expected paginated read_asset chunks, got %d", chunks)
	}
	raw, ok := StripAnchored(joined.String())
	if !ok || raw != csv {
		t.Fatalf("paginated read_asset lines round-trip failed: %q -> (%q, %v)", joined.String(), raw, ok)
	}
	if !strings.Contains(joined.String(), "\r\n3#") || !strings.Contains(joined.String(), "\r\n4#") {
		t.Fatalf("expected continuous 1-based line numbers across chunks: %q", joined.String())
	}

	// Outline reports exact 1-based line and endLine for every heading.
	out, err := outline.Run(c, []byte(`{"id":"Paper.md"}`))
	if err != nil {
		t.Fatal(err)
	}
	headings := out["headings"].([]Fields)
	if len(headings) != 4 {
		t.Fatalf("expected 4 headings, got %+v", headings)
	}
	if headings[1]["text"] != "Methods" || headings[1]["line"] != 5 || headings[1]["endLine"] != 12 {
		t.Fatalf("unexpected Methods line range: %+v", headings[1])
	}
	if headings[3]["text"] != "End" || headings[3]["line"] != 13 || headings[3]["endLine"] != 15 {
		t.Fatalf("unexpected End line range: %+v", headings[3])
	}
}

func formatInt64(v int64) string {
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}

func TestReadWithLinesAndLineRanges(t *testing.T) {
	text := "🚀 line 1\r\nline 2\r\nline 3\r\nline 4\r\n"
	c := &Call{Files: library{texts: map[string]string{"Note.md": text}}}

	out, err := read.Run(c, []byte(`{"id":"Note.md","fromLine":2,"toLine":3,"lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	gotText := out["text"].(string)
	raw, ok := StripAnchored(gotText)
	if !ok || raw != "line 2\r\nline 3\r\n" {
		t.Fatalf("unexpected anchored range: %q -> (%q, %v)", gotText, raw, ok)
	}
	if !strings.HasPrefix(gotText, "2#") || !strings.Contains(gotText, "\r\n3#") {
		t.Fatalf("expected 1-based line numbers 2 and 3, got %q", gotText)
	}

	// Mid-line UTF-16 from with lines: true aligns to full line so hashes match document.
	out, err = read.Run(c, []byte(`{"id":"Note.md","from":4,"to":14,"lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	raw, ok = StripAnchored(out["text"].(string))
	if !ok || raw != "🚀 line 1\r\nline 2\r\n" {
		t.Fatalf("mid-line read with lines:true did not align: %q", raw)
	}

	// Pagination with Limits.Read cuts on line boundaries and returns nextLine.
	c.Limits.Read = 24
	out, err = read.Run(c, []byte(`{"id":"Note.md","lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if out["nextLine"] == nil || out["nextFrom"] == nil {
		t.Fatalf("expected pagination markers, got %+v", out)
	}
	if _, ok := StripAnchored(out["text"].(string)); !ok {
		t.Fatalf("paginated output had malformed anchor: %q", out["text"])
	}
}

func TestLongLineReadAndPatchDoNotLoseTail(t *testing.T) {
	longPara := "START_HEAD " + strings.Repeat("word ", 40) + "IMPORTANT_TAIL"
	note := longPara + "\nshort line\n"
	c := &Call{
		Files:  library{texts: map[string]string{"Long.md": note, "long.txt": note}},
		Limits: Limits{Read: 64},
	}

	// Reading a line longer than Limits.Read with lines:true omits anchor prefix and nextLine.
	out, err := read.Run(c, []byte(`{"id":"Long.md","lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	text1 := out["text"].(string)
	if strings.HasPrefix(text1, "1#") {
		t.Fatalf("clipped long line must not carry an anchor prefix: %q", text1)
	}
	if out["nextLine"] != nil {
		t.Fatalf("clipped long line must omit nextLine to avoid looping: %+v", out)
	}
	nextFrom, ok := out["nextFrom"].(int)
	if !ok || nextFrom <= 0 {
		t.Fatalf("expected positive nextFrom, got %+v", out)
	}
	if out["note"] == nil {
		t.Fatalf("expected explanatory note for clipped long line: %+v", out)
	}

	// Continuing with from: nextFrom even with lines:true advances instead of rewinding to 0.
	out2, err := read.Run(c, []byte(`{"id":"Long.md","from":`+formatInt64(int64(nextFrom))+`,"lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if strings.HasPrefix(out2["text"].(string), "1#") {
		t.Fatalf("mid-line continuation must not anchor partial line: %q", out2["text"])
	}
	if nf2, ok := out2["nextFrom"].(int); ok && nf2 <= nextFrom {
		t.Fatalf("mid-line read did not advance: %d -> %d", nextFrom, nf2)
	}

	// read_asset on a >Limits.Read line also omits anchors and advances cleanly.
	aOut, err := readAsset.Run(c, []byte(`{"id":"long.txt","lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if strings.HasPrefix(aOut["text"].(string), "1#") || aOut["note"] == nil {
		t.Fatalf("read_asset clipped line must omit anchor and explain: %+v", aOut)
	}
	nextOff := aOut["nextOffset"].(int64)
	aOut2, err := readAsset.Run(c, []byte(`{"id":"long.txt","offset":`+formatInt64(nextOff)+`,"lines":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if strings.HasPrefix(aOut2["text"].(string), "1#") {
		t.Fatalf("read_asset mid-line continuation must not emit wrong hash: %q", aOut2["text"])
	}

	// Defense-in-depth: patch_note refuses anchor-only replacement of a line longer than Limits.Read.
	lines := splitDocLines(note)
	a1 := "1#" + lines[0].hash
	mc := &memChanges{doc: vault.Document{Entry: vault.Entry{ID: "n1", Path: "Long.md", Kind: vault.KindNote}, Text: note}}
	pc := &Call{Changes: mc, Limits: Limits{Read: 64}}
	_, err = patchNote.Run(pc, []byte(`{"id":"n1","edits":[{"start":"`+a1+`","replacement":"truncated"}]}`))
	p, ok := AsProblem(err)
	if !ok || p.Code != "line_too_long" {
		t.Fatalf("expected line_too_long error, got %v", err)
	}
	if !strings.Contains(mc.doc.Text, "IMPORTANT_TAIL") {
		t.Fatalf("tail was lost!")
	}
	// Editing the long line via expectedText succeeds and preserves the unread tail.
	if _, err := patchNote.Run(pc, []byte(`{"id":"n1","edits":[{"expectedText":"START_HEAD","replacement":"UPDATED_HEAD"}]}`)); err != nil {
		t.Fatalf("expectedText edit on long line failed: %v", err)
	}
	if !strings.Contains(mc.doc.Text, "UPDATED_HEAD") || !strings.Contains(mc.doc.Text, "IMPORTANT_TAIL") {
		t.Fatalf("expectedText edit lost head or tail: %q", mc.doc.Text)
	}
}

func TestAfterZeroRespectsFrontmatter(t *testing.T) {
	cases := []struct {
		name string
		kind vault.Kind
		in   string
		rep  string
		want string
	}{
		{
			name: "LF frontmatter",
			kind: vault.KindNote,
			in:   "---\ntitle: Test\ntags: [a]\n---\nBody\n",
			rep:  "# Intro",
			want: "---\ntitle: Test\ntags: [a]\n---\n# Intro\nBody\n",
		},
		{
			name: "CRLF frontmatter",
			kind: vault.KindNote,
			in:   "---\r\ntitle: Test\r\n---\r\nBody\r\n",
			rep:  "# Intro",
			want: "---\r\ntitle: Test\r\n---\r\n# Intro\r\nBody\r\n",
		},
		{
			name: "frontmatter at EOF without trailing newline",
			kind: vault.KindNote,
			in:   "---\ntitle: Test\n---",
			rep:  "Body",
			want: "---\ntitle: Test\n---\nBody",
		},
		{
			name: "asset ignores frontmatter syntax",
			kind: vault.KindAsset,
			in:   "---\ntitle: Test\n---\nBody\n",
			rep:  "# Header",
			want: "# Header\n---\ntitle: Test\n---\nBody\n",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := vault.Document{Entry: vault.Entry{ID: "d1", Path: "Doc.md", Kind: tc.kind}, Text: tc.in}
			got, err := runPatch(t, doc, nil, `{"id":"d1","edits":[{"after":"0","replacement":"`+tc.rep+`"}]}`)
			if err != nil {
				t.Fatal(err)
			}
			if got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestWriteNoteStripsLeakedAnchorsAndRealAnchorTextPreserved(t *testing.T) {
	orig := "# Notes\nFirst line\nSecond line\n"
	doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Notes.md", Kind: vault.KindNote}, Text: orig}
	lines := splitDocLines(orig)

	t.Run("write_note strips leaked anchors", func(t *testing.T) {
		leaked := FormatAnchored(orig, 0, len(orig)) + "4#zz|Fourth line\n"
		mc := &memChanges{doc: doc}
		c := &Call{Changes: mc}
		args := `{"id":"n1","text":` + `"` + strings.ReplaceAll(leaked, "\n", `\n`) + `"` + `}`
		if _, err := writeNote.Run(c, []byte(args)); err != nil {
			t.Fatal(err)
		}
		want := orig + "Fourth line\n"
		if mc.doc.Text != want {
			t.Fatalf("write_note saved anchors: got %q, want %q", mc.doc.Text, want)
		}
	})

	t.Run("real text looking like anchor is preserved", func(t *testing.T) {
		// "1#ok|done" uses 'o' (outside anchorAlphabet); "2#zz|literal" does not match line 2's hash.
		otherHash := "zz"
		if lines[1].hash == otherHash {
			otherHash = "yy"
		}
		a2 := "2#" + lines[1].hash
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+a2+`","replacement":"2#`+otherHash+`|literal text"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(got, "2#"+otherHash+"|literal text") {
			t.Fatalf("real anchor-like text was stripped: %q", got)
		}

		// Non-alphabet words like "1#ok|done" are never stripped even with after: 0.
		got, err = runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"0","replacement":"1#ok|done"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(got, "1#ok|done\n") {
			t.Fatalf("non-alphabet text was stripped: %q", got)
		}

		// Editing a note that literally starts with an anchor-like token on that line.
		docLit := vault.Document{Entry: doc.Entry, Text: "1#a7|example\nSecond\n"}
		litLines := splitDocLines(docLit.Text)
		got, err = runPatch(t, docLit, nil, `{"id":"n1","edits":[{"start":"1#`+litLines[0].hash+`","expectedText":"1#a7|example","replacement":"1#a7|updated"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		if got != "1#a7|updated\nSecond\n" {
			t.Fatalf("literal anchor text mangled: %q", got)
		}
	})
}

func TestEditsPreserveUntouchedLineEndings(t *testing.T) {
	mixed := "header\r\nline1\nline2\nline3\r\nline4\n"
	doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Mixed.md", Kind: vault.KindNote}, Text: mixed}
	lines := splitDocLines(mixed)

	t.Run("expectedText in LF region of mixed-EOL file", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"expectedText":"line1\nline2","replacement":"line1\nLINE2"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "header\r\nline1\nLINE2\nline3\r\nline4\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("expectedText spanning mixed CRLF and LF", func(t *testing.T) {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"expectedText":"line2\nline3\nline4","replacement":"line2\nLINE3\nline4"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "header\r\nline1\nline2\nLINE3\r\nline4\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("start..end anchor range preserves per-line EOLs", func(t *testing.T) {
		s := "2#" + lines[1].hash
		e := "4#" + lines[3].hash
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+s+`","end":"`+e+`","replacement":"line1\nLINE2\nline3"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "header\r\nline1\nLINE2\nline3\r\nline4\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("after anchor uses local line ending", func(t *testing.T) {
		a := "2#" + lines[1].hash
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"`+a+`","replacement":"inserted"}]}`)
		if err != nil {
			t.Fatal(err)
		}
		want := "header\r\nline1\ninserted\nline2\nline3\r\nline4\n"
		if got != want {
			t.Fatalf("got %q, want %q", got, want)
		}
	})

	t.Run("write_note preserves untouched CRLF lines", func(t *testing.T) {
		mc := &memChanges{doc: doc}
		c := &Call{Changes: mc}
		if _, err := writeNote.Run(c, []byte(`{"id":"n1","text":"header\nline1\nLINE2\nline3\nline4\n"}`)); err != nil {
			t.Fatal(err)
		}
		want := "header\r\nline1\nLINE2\nline3\r\nline4\n"
		if mc.doc.Text != want {
			t.Fatalf("got %q, want %q", mc.doc.Text, want)
		}
	})
}

// Blank lines and closing braces look the same everywhere. After an edit above, another one
// has the number of an old anchor.
func TestAnOldAnchorNeverHitsAnotherLineThatLooksTheSame(t *testing.T) {
	const code = "func a() {\n\treturn\n}\n\nfunc b() {\n\treturn\n}\n\nfunc c() {\n\treturn\n}\n"
	anchor := func(text string, n int) string { return fmt.Sprintf("%d#%s", n, splitDocLines(text)[n-1].hash) }
	for name, tc := range map[string]struct{ text, first, second string }{
		"blank line": {"Alpha\n\nBeta\n\nGamma\n\nDelta\n", `{"after":"%s","replacement":"New\n"}`, `{"after":"%s","replacement":"After Gamma"}`},
		"brace":      {code, `{"start":"%s","end":"%s","replacement":""}`, `{"start":"%s","replacement":"\tpanic(1)"}`},
	} {
		doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Code.md", Kind: vault.KindNote}, Text: tc.text}
		first, second := fmt.Sprintf(tc.first, anchor(tc.text, 2)), fmt.Sprintf(tc.second, anchor(tc.text, 6))
		if name == "brace" {
			first = fmt.Sprintf(tc.first, anchor(tc.text, 1), anchor(tc.text, 4))
		}
		if want, err := runPatch(t, doc, nil, `{"id":"n1","edits":[`+second+`]}`); err != nil {
			t.Fatalf("%s: a fresh anchor doesn't work: %v %q", name, err, want)
		}
		after, err := runPatch(t, doc, nil, `{"id":"n1","edits":[`+first+`]}`)
		if err != nil {
			t.Fatal(err)
		}
		doc.Text = after
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[`+second+`]}`)
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" || got != after {
			t.Fatalf("%s: changed the wrong place: %v\n%s", name, err, got)
		}
		if p.Details["nearby"] == nil {
			t.Errorf("%s: no way on: %+v", name, p.Details)
		}
	}
}

// A model that isn't sure whether it did something does it again.
func TestDeletingALineTwiceWithOneAnchorFails(t *testing.T) {
	for _, text := range []string{"- x\n- x\n- x\n", "Top\n- x\n- x\n- y\n", "## A\nOne\n## A\nTwo\n## A\nThree\n"} {
		for i := range strings.Count(text, "\n") {
			lines := splitDocLines(text)
			doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "List.md", Kind: vault.KindNote}, Text: text}
			call := fmt.Sprintf(`{"id":"n1","edits":[{"start":"%d#%s","replacement":""}]}`, i+1, lines[i].hash)
			once, err := runPatch(t, doc, nil, call)
			if err != nil {
				t.Fatal(err)
			}
			doc.Text = once
			if twice, err := runPatch(t, doc, nil, call); err == nil {
				t.Errorf("deleted line %d of %q twice: %q", i+1, text, twice)
			}
		}
	}
}

// A line that is there only once keeps its anchor when something above it changes in place.
func TestAnAnchorOutlivesAnEditThatMovesNothing(t *testing.T) {
	const before = "# Title\n\nOne\n\nTwo\n\nThree\n"
	after := strings.Replace(before, "One", "1", 1)
	a, b := splitDocLines(before), splitDocLines(after)
	for _, n := range []int{1, 5, 6, 7} {
		if a[n-1].hash != b[n-1].hash {
			t.Errorf("line %d has another anchor", n)
		}
	}
	if a[1].hash == b[1].hash || a[3].hash == b[3].hash {
		t.Error("a blank line beside the edit has the same anchor")
	}
}

// Chats that began before 2027 still have anchors with the hash of the line alone.
func TestAnchorsOfOlderChats(t *testing.T) {
	const text = "Alpha\n\nBeta\n\nGamma\n"
	old := func(n int) string {
		return fmt.Sprintf("%d#%s", n, shortHash(hashOn(hashStart, strings.Split(text, "\n")[n-1])))
	}
	doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Old.md", Kind: vault.KindNote}, Text: text}
	for n := 1; n <= 5; n++ {
		got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"start":"`+old(n)+`","replacement":"x"}]}`)
		if p, ok := AsProblem(err); !ok || p.Code != "text_mismatch" || p.Details["nearby"] == nil || got != text {
			t.Errorf("line %d: %v %q", n, err, got)
		}
	}
	// A model that repeats them in the text must not write them into the note.
	var tagged strings.Builder
	for n, line := range strings.SplitAfter(strings.TrimSuffix(text, "\n"), "\n") {
		tagged.WriteString(old(n+1) + "|" + line)
	}
	if got, changed := stripLeakedAnchors(text, splitDocLines(text), tagged.String()); !changed || got+"\n" != text {
		t.Errorf("%v %q", changed, got)
	}
}

// A model repeats the anchors of what it read, also that of a blank line, which then is all there is of it.
func TestARepeatedAnchorKeepsItsBlankLine(t *testing.T) {
	const text = "one\ntwo\n\nfour\n"
	doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Blank.md", Kind: vault.KindNote}, Text: text}
	at := func(n int) string { return fmt.Sprintf("%d#%s", n, splitDocLines(text)[n-1].hash) }
	for _, tc := range []struct{ edit, want string }{
		{`"start":"` + at(2) + `","end":"` + at(3) + `","replacement":"` + at(2) + `|TWO\n` + at(3) + `|"`, "one\nTWO\n\nfour\n"},
		{`"start":"` + at(2) + `","end":"` + at(3) + `","replacement":"` + at(2) + `|TWO\n` + at(3) + `|\n"`, "one\nTWO\n\nfour\n"},
		{`"start":"` + at(3) + `","replacement":"` + at(3) + `|"`, text},
		{`"start":"` + at(2) + `","end":"` + at(3) + `","replacement":"TWO\n"`, "one\nTWO\nfour\n"},
		{`"start":"` + at(2) + `","end":"` + at(3) + `","replacement":""`, "one\nfour\n"},
	} {
		if got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{`+tc.edit+`}]}`); err != nil || got != tc.want {
			t.Errorf("%s\ngot %q, %v, want %q", tc.edit, got, err, tc.want)
		}
	}
}

func TestAdjacentEditsInOnePatch(t *testing.T) {
	text := "one\ntwo\nthree\n"
	doc := vault.Document{Entry: vault.Entry{ID: "n1", Path: "Adj.md", Kind: vault.KindNote}, Text: text}
	lines := splitDocLines(text)
	a1 := "1#" + lines[0].hash
	a2 := "2#" + lines[1].hash

	// Insert after line 1 AND replace line 2 in the same patch (both share From == len("one\n")).
	got, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"`+a1+`","replacement":"between"},{"start":"`+a2+`","replacement":"TWO"}]}`)
	if err != nil {
		t.Fatalf("adjacent insert+replace failed: %v", err)
	}
	if got != "one\nbetween\nTWO\nthree\n" {
		t.Fatalf("got %q", got)
	}

	// Insert at top AND replace line 1 (both share From == 0).
	got, err = runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"0","replacement":"zero"},{"start":"`+a1+`","replacement":"ONE"}]}`)
	if err != nil {
		t.Fatalf("adjacent top-insert+replace failed: %v", err)
	}
	if got != "zero\nONE\ntwo\nthree\n" {
		t.Fatalf("got %q", got)
	}

	// Two insertions at the exact same position are still rejected as overlapping.
	if _, err := runPatch(t, doc, nil, `{"id":"n1","edits":[{"after":"`+a1+`","replacement":"x"},{"after":"`+a1+`","replacement":"y"}]}`); err == nil {
		t.Fatal("expected two insertions at same offset to be rejected")
	}
}

func TestMatchHintsUnsortedSpansDoNotPanic(t *testing.T) {
	text := "alpha\nrepeat\nmiddle\nrepeat\nomega\n"
	first := strings.Index(text, "repeat")
	second := strings.LastIndex(text, "repeat")
	// Lower passage before higher passage (reverse order).
	spans := []Span{{second, second + len("repeat")}, {first, first + len("repeat")}}
	hints, total := matchHints(text, spans, "repeat")
	if total != 2 || len(hints) != 2 || hints[0].Line != 2 || hints[1].Line != 4 {
		t.Fatalf("unexpected hints for reverse spans: total=%d hints=%+v", total, hints)
	}
}
