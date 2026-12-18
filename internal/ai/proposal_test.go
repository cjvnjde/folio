package ai

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestProposalBoundaries(t *testing.T) {
	r := region{ID: "a", Text: "\U0001f680\r\nalpha banana", from: 11}
	reply, edits, err := validate(r, `{"reply":"shorter","edits":[{"regionId":"a","expected":"alpha","replacement":"A"}]}`)
	if err != nil || reply != "shorter" || len(edits) != 1 || edits[0] != (patch{From: 15, To: 20, Expected: "alpha", Replacement: "A"}) {
		t.Fatalf("wrong UTF-16 coordinates: %+v %v", edits, err)
	}
	for name, changes := range map[string]string{
		"context region":                `{"regionId":"b","expected":"alpha","replacement":"x"}`,
		"outside":                       `{"regionId":"a","expected":"other","replacement":"x"}`,
		"ambiguous overlapping matches": `{"regionId":"a","expected":"ana","replacement":"x"}`,
		"overlap":                       `{"regionId":"a","expected":"alpha","replacement":"x"},{"regionId":"a","expected":"lph","replacement":"y"}`,
		"split CRLF":                    `{"regionId":"a","expected":"\n","replacement":"x"}`,
		"missing replacement":           `{"regionId":"a","expected":"alpha"}`,
		"null replacement":              `{"regionId":"a","expected":"alpha","replacement":null}`,
		"invalid scalar":                `{"regionId":"a","expected":"alpha","replacement":"\ud800"}`,
		"NUL":                           `{"regionId":"a","expected":"alpha","replacement":"\u0000"}`,
		"duplicate key":                 `{"regionId":"b","regionId":"a","expected":"alpha","replacement":"x"}`,
		"empty match":                   `{"regionId":"a","expected":"","replacement":"x"}`,
		"extra path":                    `{"regionId":"a","expected":"alpha","path":"README.md","replacement":"x"}`,
	} {
		if _, edits, err := validate(r, `{"reply":"done","edits":[`+changes+`]}`); err == nil || len(edits) > 0 {
			t.Errorf("accepted %s: %+v", name, edits)
		}
	}
	_, edits, err = validate(region{ID: "a"}, `{"reply":"start","edits":[{"regionId":"a","expected":"","replacement":"Hello"}]}`)
	if err != nil || len(edits) != 1 || edits[0].From != 0 || edits[0].To != 0 || edits[0].Replacement != "Hello" {
		t.Fatalf("empty page insertion: %+v %v", edits, err)
	}
}

func TestLongSelectionPlanAndRetrieval(t *testing.T) {
	text := "# First\r\n" + strings.Repeat("\U0001f680", 4000) + strings.Repeat("\r\nhello ", 1500) + "\r\n## Endangered\r\nLast section"
	pos := 0
	for _, p := range editPlan(text) {
		if pos != p.start || p.end <= pos || p.end-pos > regionBytes || !utf8.ValidString(text[pos:p.end]) || !boundary(text, p.end) {
			t.Fatalf("unsafe plan near byte %d: %+v", pos, p)
		}
		pos = p.end
	}
	if pos != len(text) {
		t.Fatal("plan omitted tail")
	}
	parts, omitted := retrieve("Example.md", text, "Which are endangered?", 2048)
	if !omitted || len(parts) == 0 || !strings.Contains(parts[len(parts)-1].Text, "Last section") {
		t.Fatalf("lost relevant heading: %v, %d sections", omitted, len(parts))
	}
}
