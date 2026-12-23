package ai

import (
	"strings"
	"testing"
)

func TestProposalBoundaries(t *testing.T) {
	r := map[string]*region{"a": {ID: "a", Text: "\U0001f680\r\nalpha banana", from: 11}}
	reply, edits, err := validate(r, `{"reply":"shorter","edits":[{"regionId":"a","expected":"alpha","replacement":"A"}]}`)
	if err != nil || reply != "shorter" || len(edits) != 1 || edits[0] != (ProposedEdit{From: 15, To: 20, Expected: "alpha", Replacement: "A"}) {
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
	_, edits, err = validate(map[string]*region{"a": {ID: "a"}}, `{"reply":"start","edits":[{"regionId":"a","expected":"","replacement":"Hello"}]}`)
	if err != nil || len(edits) != 1 || edits[0].From != 0 || edits[0].To != 0 || edits[0].Replacement != "Hello" {
		t.Fatalf("empty page insertion: %+v %v", edits, err)
	}
}

func TestLongSummaryKeepsTheChanges(t *testing.T) {
	regions := map[string]*region{"a": {ID: "a", Text: "one"}}
	reply, edits, err := validate(regions, `{"reply":"`+strings.Repeat("я", 5000)+`","edits":[{"regionId":"a","expected":"one","replacement":"two"}]}`)
	if err != nil || len(edits) != 1 || len(reply) > 4096 || !strings.HasSuffix(reply, "я…") {
		t.Fatalf("%d bytes, %d edits, %v", len(reply), len(edits), err)
	}
}

func TestLongAttachmentRetrieval(t *testing.T) {
	text := "# First\r\n" + strings.Repeat("\U0001f680", 4000) + strings.Repeat("\r\nhello ", 1500) + "\r\n## Endangered\r\nLast section"
	parts, omitted := retrieve("Example.md", text, "Which are endangered?", 2048)
	if !omitted || len(parts) == 0 || !strings.Contains(parts[len(parts)-1].Text, "Last section") {
		t.Fatalf("lost relevant heading: %v, %d sections", omitted, len(parts))
	}
}

func TestLayoutEdits(t *testing.T) {
	regions := map[string]*region{"a": {ID: "a", Text: "😃\r\n| Name | Price |", from: 3}}
	request := func(args string) string {
		return `{"reply":"ok","edits":[{"regionId":"a","expected":"Name","layout":` + args + `}]}`
	}
	_, edits, err := validate(regions, request(`{"heightScale":1.25,"equalColumns":true}`))
	if err != nil || len(edits) != 1 || !edits[0].Layout.EqualColumns || edits[0].From != 9 || edits[0].Replacement != "Name" {
		t.Fatalf("%+v %v", edits, err)
	}
	if _, edits, err := validate(regions, request(`{"fullWidth":true}`)); err != nil || len(edits) != 1 || !edits[0].Layout.FullWidth {
		t.Fatalf("full width: %+v %v", edits, err)
	}
	for _, args := range []string{`{}`, `{"fullWidth":true,"widthScale":1.1}`, `{"fullWidth":true,"width":400}`, `{"reset":true,"width":120}`, `{"height":999999}`, `{"heightScale":-1}`, `{"columnWidths":[12,88]}`, `{"style":"foo"}`} {
		if _, _, err := validate(regions, request(args)); err == nil {
			t.Errorf("accepted %s", args)
		}
	}
}
