package ai

import (
	"regexp"
	"slices"
	"strings"

	"folio/internal/tools"
)

// A model can write the DOI of a paper from memory, and that is often the one of
// another paper. So Folio knows what a run got to see, and asks about the others.

const askedReferences = 20 // at once

// saw notes the papers that something names which the run got.
func (w *work) saw(text string) {
	w.papers = append(w.papers, tools.PapersSeen(text)...)
}

// fromMemory returns the papers in a text of the model that the run saw nowhere.
func (w *work) fromMemory(text string) []string {
	named := tools.PapersIn(text)
	if len(named) == 0 {
		return nil
	}
	prompt, err := w.prompt()
	if err != nil {
		return nil
	}
	known := slices.Clone(w.papers)
	all := w.conversation(prompt)
	for i, m := range all {
		if m.Role == "assistant" && i >= len(all)-len(w.toolHistory) {
			continue // It wrote this itself, just now.
		}
		switch content := m.Content.(type) {
		case string:
			known = append(known, tools.PapersSeen(content)...)
		case []contentPart:
			for _, part := range content {
				known = append(known, tools.PapersSeen(part.Text)...)
			}
		}
	}
	// The address of a page can go on after the DOI.
	list := strings.Join(known, "\n")
	return slices.DeleteFunc(named, func(name string) bool { return strings.Contains(list, name) })
}

// askAbout has the model look up what it wrote into a note from memory. It does so
// once for each paper, before the answer.
func (w *work) askAbout(call toolCall, r result) result {
	if t, ok := w.tool(call.Function.Name); !ok || !t.Changes || r.Failed {
		return r
	}
	unknown := w.fromMemory(call.Function.Arguments)
	if len(unknown) == 0 {
		return r
	}
	r.Reply = ""
	r.Content = withField(r.Content, "unknownReferences", map[string]any{
		"references": unknown[:min(len(unknown), askedReferences)],
		"message":    "The change is made, but you saw these nowhere, so they can be other papers. Look for each paper by its title with search_papers. Then correct the reference, or take the DOI out.",
	})
	return r
}

// withoutMemory takes such references out of the report of a helper.
func (w *work) withoutMemory(report string) string {
	for _, name := range w.fromMemory(report) {
		number := regexp.MustCompile(`(?i)` + regexp.QuoteMeta(strings.TrimPrefix(name, "arxiv:")))
		report = number.ReplaceAllString(report, "(number not known)")
	}
	return report
}
