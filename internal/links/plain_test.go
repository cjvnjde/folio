package links

import "testing"

func TestATextAsItReads(t *testing.T) {
	for text, want := range map[string]string{
		"## Result\n\nThe *first* **bold\nword** and `code`.\n\n- one\n- two": "Result The first bold word and code. one two",
		`It [works](https://example.org "quoted words") \*well\* &amp; fast.`: "It works *well* & fast.",
		"Look:\n\n```go\nfunc main() {}\n```\n\nDone.":                        "Look: Done.",
		"See [[Work/Plan.md|the plan]] and #tag.":                             "See Plan and #tag.",
		"": "",
	} {
		if got := Plain(text); got != want {
			t.Errorf("%q: %q, want %q", text, got, want)
		}
	}
}
