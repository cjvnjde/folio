package tools

import (
	_ "embed"
	"encoding/json/v2"
	"slices"
	"strings"
	"unicode"

	"folio/internal/sheet"
)

// The guide tells a model how to work with Folio, in topics that it loads when
// it needs them, like the skills of a coding agent. A model always sees the
// names and descriptions, in the description of the guide tool. The text of a
// topic costs nothing until a request is about it. contributing/tools.md tells
// how to write one.
//
// Nothing in a topic may depend on whether the assistant or an MCP client reads it.

// Basics is what every model needs that has the tools: what Folio adds to
// Markdown. The assistant always has it in its instructions.
//
//go:embed guide/basics.md
var Basics string

// A Topic is a part of the guide.
type Topic struct {
	Name string
	// Description is all that a model knows before it loads the topic. It has to
	// name what an owner asks for, and what a model would do without the topic.
	Description string
	Text        string
	// Tools are of no use without the topic. The assistant gets them together with
	// it. MCP clients keep one list of tools, so they always have them.
	Tools []string
	// Words in a message of the owner call for the topic, so that a model doesn't
	// have to ask for it. A * at the end stands for any ending. They are only a
	// shortcut: a model understands other words and languages by itself.
	Words []string
	// Signs in Markdown show that the topic is about something in it.
	Signs []string
}

var (
	//go:embed guide/canvas.md
	canvasGuide string
	//go:embed guide/widgets.md
	widgetGuide string
	//go:embed guide/comments.md
	commentGuide string
	//go:embed guide/views.md
	viewGuide string
	//go:embed guide/charts.md
	chartGuide string
	//go:embed guide/schedule.md
	scheduleGuide string
	//go:embed guide/skills.md
	skillsGuide string
	//go:embed guide/research.md
	researchGuide string
	//go:embed guide/sheets.md
	sheetGuide string
	//go:embed guide/icons.md
	iconGuide string
	//go:embed guide/collapse.md
	collapseGuide string
)

// Topics are the parts of the guide beside the basics.
var Topics = []Topic{{
	Name: "canvas",
	Description: "Drawing on a canvas: boxes, arrows, texts, sketches and pictures that are placed freely. " +
		"ALWAYS load this when the owner wants something drawn, sketched, mapped out or arranged visually, such as a mind map, a floor plan, a timeline or a mood board, or wants anything on a canvas or whiteboard added, moved, colored, connected or removed. " +
		"Do not draw it with characters, HTML, SVG or mermaid instead, and do not say that you can't draw; load this first. " +
		"Not for a plain flowchart or sequence diagram in a note, which is a mermaid block, and not for a question about what a canvas shows, for which read_canvas is enough.",
	Text:  canvasGuide,
	Tools: []string{"edit_canvas"},
	Words: []string{"canvas", "canvases", "excalidraw", "whiteboard*", "draw", "draws", "drawn", "drawing*", "sketch*", "mindmap*", "mind map*"},
	Signs: []string{CanvasExt},
}, {
	Name: "widgets",
	Description: "Interactive HTML in a note: calculators, sliders, timers, filters, small tools and games. " +
		"ALWAYS load this before you write or change an html-embed block or an HTML file, and when the owner wants something in a note that calculates, reacts, moves or can be clicked. " +
		"Do not write the HTML directly, not even a short piece; load this first. " +
		"Not for code samples, plain tables, charts of a table, collapsed text or mermaid blocks.",
	Text:  widgetGuide,
	Words: []string{"widget*", "interactive", "html", "slider*", "calculator*"},
	Signs: []string{"html-embed", ".html)", ".html]]"},
}, {
	Name: "comments",
	Description: "Comments on passages of a note, with their replies, which the owner sees beside the text. " +
		"ALWAYS load this when the owner wants comments read, answered, worked through, resolved or deleted, asks what is still open or was discussed about a text, or wants a review with remarks at the places that they are about. " +
		"Do not say that there are no comments, and do not write remarks into the text of the note instead; load this first. " +
		"Not for a question or an opinion about a text that you answer in the chat, not for open tasks, which are in the Markdown, and not for comments in code.",
	Text:  commentGuide,
	Tools: []string{"list_threads", "create_thread", "reply", "resolve", "reopen", "reanchor_thread", "delete_thread"},
	Words: []string{"comment*"},
	Signs: []string{"#comment-"},
}, {
	Name: "views",
	Description: "Views in a note that list other notes or tasks and stay up to date: a table, a list, a board, cards with pictures or a calendar. " +
		"ALWAYS load this when the owner wants an overview, an index, a tracker or a kanban board of notes, a list of open tasks from several notes, or a folio-view block changed. " +
		"Do not type the list or table yourself, because it would soon be out of date; load this first. " +
		"Not for a table with facts that are in no other note, nor for a question that you answer in the chat.",
	Text:  viewGuide,
	Words: []string{"kanban*", "dynamic view*"},
	Signs: []string{"folio-view"},
}, {
	Name: "charts",
	Description: "Charts of numbers in a note. " +
		"ALWAYS load this when the owner wants a chart, a graph or a pie, or wants to see numbers compared or changing. " +
		"Do not draw it with HTML, SVG or mermaid; load this first. " +
		"Not for a flowchart.",
	Text:  chartGuide,
	Words: []string{"chart*", "graph", "graphs", "histogram*"},
	Signs: []string{"folio-chart"},
}, {
	Name: "sheets",
	Description: "Sheets: spreadsheets in .sheet files. " +
		"ALWAYS load this when the owner wants a spreadsheet or a table that calculates, or one changed. " +
		"Not for plain tables, nor to read one.",
	Text:  sheetGuide,
	Tools: []string{"edit_sheet"},
	Words: []string{"spreadsheet*", "sheet", "sheets"},
	Signs: []string{sheet.Ext + ")", sheet.Ext + "]]", sheet.Ext + "|"},
}, {
	Name: "schedule",
	Description: "Automations: what Folio runs on a schedule, such as a Friday summary. " +
		"ALWAYS load this when the owner wants something done regularly or automatically; never say you can't. " +
		"Not for dates they only write down.",
	Text:  scheduleGuide,
	Words: []string{"schedule*", "recurring", "automation*", "every day", "every morning", "every evening", "every weekday", "every week", "every month", "every hour"},
	Signs: []string{"\nschedule: ", "automations/"},
}, {
	Name: "skills",
	Description: "Skills: reusable instructions in the Skills folder loaded automatically or with /. " +
		"ALWAYS load this before creating, editing or debugging a skill, or turning a chat workflow into one. " +
		"Do not edit files in Skills directly; load this first. " +
		"Not for running a skill (use use_skill), Project.md, templates or automations.",
	Text:  skillsGuide,
	Words: []string{"skill", "skills"},
	Signs: []string{"skills/"},
}, {
	Name: "research",
	Description: "Thorough research: what science or many sources say about a question, with every claim checked. " +
		"ALWAYS load this when the owner wants papers on a topic found or compared, a literature review, the state of research, evidence for or against something, a topic looked into in depth, or the claims and sources of a text checked. " +
		"Do not answer such a request from memory or after one search; load this first. " +
		"Not for one fact, nor for a page or paper that the owner names and only wants read or summed up, and not for what is in the owner's own notes.",
	Text:  researchGuide,
	Words: []string{"literature review*", "scientific papers", "research papers", "meta analys*", "peer reviewed", "fact check*"},
}, {
	Name: "icons",
	Description: "The icon of a note: an emoji or a picture. " +
		"ALWAYS load this when the owner wants an emoji or icon for a note; do not write it into the text. " +
		"Not for emoji in a text.",
	Text:  iconGuide,
	Tools: []string{"set_icon"},
	Words: []string{"icon", "icons", "emoji*"},
}, {
	Name: "collapse",
	Description: "Collapsing and opening the sections of a note. " +
		"ALWAYS load this when the owner wants headings or blocks collapsed, folded or opened; do not change the text for it.",
	Text:  collapseGuide,
	Tools: []string{"fold_sections"},
	Words: []string{"collapse*", "collapsing", "uncollapse*", "fold", "folds", "folded", "folding", "unfold*"},
}}

// TopicNamed finds a topic.
func TopicNamed(name string) (Topic, bool) {
	at := slices.IndexFunc(Topics, func(t Topic) bool { return t.Name == name })
	if at < 0 {
		return Topic{}, false
	}
	return Topics[at], true
}

// TopicOf finds the topic that a tool belongs to.
func TopicOf(tool string) (Topic, bool) {
	at := slices.IndexFunc(Topics, func(t Topic) bool { return slices.Contains(t.Tools, tool) })
	if at < 0 {
		return Topic{}, false
	}
	return Topics[at], true
}

// Wanted tells whether a message of the owner asks for the topic.
func (t Topic) Wanted(message string) bool {
	return t.In(message) || slices.ContainsFunc(t.Words, func(word string) bool { return mentions(message, word) })
}

// In tells whether something in a Markdown text is what the topic is about.
func (t Topic) In(text string) bool {
	text = strings.ToLower(text)
	return slices.ContainsFunc(t.Signs, func(sign string) bool { return strings.Contains(text, sign) })
}

// mentions finds whole words, in any script.
func mentions(text, word string) bool {
	word, open := strings.CutSuffix(word, "*")
	letter := func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' }
	// Every other character is a space, so a word can end in anything but a letter.
	text = " " + strings.Map(func(r rune) rune {
		if letter(r) {
			return unicode.ToLower(r)
		}
		return ' '
	}, text) + " "
	if !open {
		word += " "
	}
	return strings.Contains(text, " "+word)
}

type guideArgs struct {
	Topic string `json:"topic,omitempty"`
}

var guide = DefineWith(Tool{
	Name:        "guide",
	Description: guideDescription(),
	Activity:    "Reading the guide…",
}, SchemaOf(`{"type":"object","additionalProperties":false,"properties":{
  "topic":{"type":"string","enum":`+topicNames()+`,"description":"Leave it out for the basics."}
}}`), func(c *Call, in guideArgs) (Fields, error) {
	if slices.Contains(c.Loaded, in.Topic) {
		return Fields{"loaded": "You have this already. Go on with the request."}, nil
	}
	if in.Topic == "" {
		return Fields{"text": Basics}, nil
	}
	topic, _ := TopicNamed(in.Topic)
	return Fields{"topic": topic.Name, "text": topic.Text}, nil
})

func guideDescription() string {
	var b strings.Builder
	b.WriteString("Load Folio's instructions for a topic. Before you work on a request, compare it with these topics. When one fits, load it first and follow it: without it you don't know how this is done in Folio. Load each one once.\n")
	for _, t := range Topics {
		b.WriteString("- " + t.Name + ": " + t.Description + "\n")
	}
	b.WriteString("Without a topic you get the basics of what Folio adds to Markdown: links, collapsed text, tags, templates, skills and lists of notes. Read them before you write or change a note, unless your instructions have them already.")
	return b.String()
}

func topicNames() string {
	var names []string
	for _, t := range Topics {
		names = append(names, t.Name)
	}
	list, err := json.Marshal(names)
	if err != nil {
		panic(err)
	}
	return string(list)
}
