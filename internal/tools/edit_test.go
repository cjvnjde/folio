package tools

import (
	"bytes"
	"encoding/base64"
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
		formatted := FormatAnchored(raw, 1)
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
		return string([]byte(FormatAnchored(base[lines[n-1].start:lines[n-1].end], n)))[:strings.IndexByte(FormatAnchored(base[lines[n-1].start:lines[n-1].end], n), '|')]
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

	t.Run("multi-line range relocates on unique shift and rejects ambiguous shift", func(t *testing.T) {
		shifted := "Top 1\r\nTop 2\r\nTop 3\r\n" + base
		sdoc := vault.Document{Entry: doc.Entry, Text: shifted}
		// Lines 4..6 in base shifted to lines 7..9 uniquely.
		got, err := runPatch(t, sdoc, nil, `{"id":"n1","edits":[{"start":"`+anchor(4)+`","end":"`+anchor(6)+`","replacement":"| Replaced | 1.0 |"}]}`)
		if err != nil {
			t.Fatalf("unique multi-line shift failed: %v", err)
		}
		if !strings.Contains(got, "| --- | --- |\r\n| Replaced | 1.0 |\r\n") || strings.Contains(got, "| B | — |") {
			t.Fatalf("unexpected shifted range edit: %q", got)
		}

		// Two identical blocks shifted -> ambiguous -> must fail loudly with movedTo.
		dup := "Extra\n| A | — |\n| B | — |\nGap\n| A | — |\n| B | — |\n"
		dupDoc := vault.Document{Entry: doc.Entry, Text: dup}
		dupLines := splitDocLines(dup)
		// Pass old line numbers (1 and 2 instead of 2..3 and 5..6).
		badStart := "1#" + dupLines[1].hash
		badEnd := "2#" + dupLines[2].hash
		_, err = runPatch(t, dupDoc, nil, `{"id":"n1","edits":[{"start":"`+badStart+`","end":"`+badEnd+`","replacement":"X"}]}`)
		p, ok := AsProblem(err)
		if !ok || p.Code != "text_mismatch" {
			t.Fatalf("expected ambiguous shift rejection, got %v", err)
		}
		if moved, _ := p.Details["movedTo"].([]string); len(moved) < 2 {
			t.Fatalf("expected multiple movedTo entries, got %+v", p.Details)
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

func (library) Folds(string) (map[string]bool, error) { return nil, nil }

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
