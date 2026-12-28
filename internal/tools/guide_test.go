package tools

import (
	"slices"
	"strings"
	"testing"
)

func TestTopicsAreShortUntilTheyAreLoaded(t *testing.T) {
	for _, topic := range Topics {
		// The limits of Agent Skills.
		if n := len(topic.Description); n == 0 || n > 1024 {
			t.Errorf("%s: a description of %d bytes", topic.Name, n)
		}
		if n := len(topic.Text); n == 0 || n > 20<<10 {
			t.Errorf("%s: a text of %d bytes", topic.Name, n)
		}
		if !strings.Contains(guide.Description, "- "+topic.Name+": "+topic.Description) || strings.Contains(guide.Description, topic.Text) {
			t.Errorf("%s: the guide has to show the description and not the text", topic.Name)
		}
		for _, name := range topic.Tools {
			if !slices.ContainsFunc(Shared, func(tool Tool) bool { return tool.Name == name }) {
				t.Errorf("%s: there is no tool %s", topic.Name, name)
			}
		}
		for _, word := range slices.Concat(topic.Words, topic.Signs) {
			if word != strings.ToLower(word) {
				t.Errorf("%s: %s has to be in lower case", topic.Name, word)
			}
		}
	}
}

func TestTopicsOfAMessage(t *testing.T) {
	for message, want := range map[string]string{
		"Draw our weekend in Porto":            "canvas",
		"Could you sketch-out the kitchen?":    "canvas",
		"Make a mind-map of this":              "canvas",
		"What is on the CANVAS?":               "canvas",
		"Use @Plans/Trip one.excalidraw":       "canvas",
		"Add a slider for the pace":            "widgets",
		"an interactive drawing":               "canvas widgets",
		"Color it red\n```html-embed\n<p>":     "widgets",
		"Clean the drawers and withdraw 20 €":  "",
		"The htmlish drawbridge":               "",
		"Fix my typos":                         "",
		"Do what my comments say":              "comments",
		"Compare with /n/a#comment-b":          "comments",
		"We are committed to the community":    "",
		"A kanban board of my trips":           "views",
		"Sort this\n```folio-view\nsort: x":    "views",
		"Show my costs as a bar chart":         "charts",
		"Bars please\n```folio-chart\ntype: x": "charts",
		"A flowchart in this paragraph":        "",
		"I viewed the board":                   "",
		"Every weekday at 8, list my tasks":    "schedule",
		"Schedule this for the mornings":       "schedule",
		"I walk everyday":                      "",
		"Collapse all but the costs":           "collapse",
		"It collapsed. Unfold it":              "collapse",
		"Open the note about a folder":         "",
		"":                                     "",
	} {
		var found []string
		for _, topic := range Topics {
			if topic.Wanted(message) {
				found = append(found, topic.Name)
			}
		}
		if got := strings.Join(found, " "); got != want {
			t.Errorf("%q: got %q, want %q", message, got, want)
		}
	}
	if canvas, _ := TopicNamed("canvas"); canvas.In("We draw a line here.") || !canvas.In("![Plan](Trip.excalidraw)") {
		t.Error("words in a note are no request, but a canvas in it is what the topic is about")
	}
}

func TestGuide(t *testing.T) {
	for _, tc := range []struct {
		args   string
		loaded []string
		want   string
	}{
		{`{}`, nil, Basics},
		{`{"topic":"canvas"}`, []string{""}, canvasGuide},
		{`{"topic":"canvas"}`, []string{"canvas"}, ""},
		{`{}`, []string{""}, ""},
	} {
		got, err := guide.Run(&Call{Loaded: tc.loaded}, []byte(tc.args))
		if text, _ := got["text"].(string); err != nil || text != tc.want {
			t.Errorf("%s with %q: %v %v", tc.args, tc.loaded, got, err)
		}
	}
	if _, err := guide.Run(&Call{}, []byte(`{"topic":"cooking"}`)); err == nil {
		t.Error("accepted an unknown topic")
	}
}
