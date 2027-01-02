package ai

import (
	"cmp"
	"encoding/json/v2"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"folio/internal/tools"
)

// The owner can open a list of what the assistant did for an answer. It comes from
// the calls and their results alone, so a run that goes on after a restart tells
// the same again.

// How long the list of an answer gets.
const maxActivity = 200

// How many bytes an answer keeps to compare. They come along with every look at the
// chat, and a file that no longer fits still has its versions.
const maxCompared = 512 << 10

// did adds a finished call to the list, and tells the browser.
func (w *work) did(call toolCall, r result) {
	for _, h := range r.Helped {
		w.tell(h.activity())
	}
	if len(r.Helped) > 0 {
		return
	}
	if call.Function.Name == updatePlan.Name {
		if !r.Failed {
			w.showPlan(planOf(call.Function.Arguments))
		}
		return
	}
	if call.Function.Name == askOwner.Name {
		if !r.Failed {
			w.tell(questionOf(call.Function.Arguments, r))
		}
		return
	}
	one, ok := func() (Activity, bool) {
		defer w.readDesk()()
		return w.activityOf(call, r)
	}()
	if ok {
		w.tell(one)
	}
}

func (w *work) tell(one Activity) {
	question := one.Kind == ActivityKindQuestion
	if len(w.activity) >= maxActivity && !question {
		return
	}
	// A long page or note comes in several parts, and a note can be edited often.
	same := func(other Activity) bool {
		return one.Server == nil && one.Kind != ActivityKindHelper && one.Kind != ActivityKindCode && one.Kind != ActivityKindDecision && other.Text == one.Text && other.Query == one.Query && other.URL == one.URL && other.Path == one.Path && (one.Text != readMemory.Did && one.Text != "Read a chat" || other.Note == one.Note)
	}
	if !question && slices.ContainsFunc(w.activity, same) {
		return
	}
	w.activity = append(w.activity, one)
	if w.send != nil {
		w.send(RunEvent{Did: &one})
	}
}

// compare adds what is different in the text of each file to the line about its first
// change.
func (w *work) compare() {
	left := maxCompared
	seen := map[string]bool{}
	for i := range w.activity {
		one := &w.activity[i]
		d := w.drafts[one.file]
		if d == nil || d.Revision == 0 || seen[one.file] {
			continue
		}
		seen[one.file] = true
		changes, size := d.compared(), 0
		for _, c := range changes {
			size += len(c.Before) + len(c.After)
		}
		if size <= left {
			one.Changes, left = changes, left-size
		}
	}
}

// uncompared is the list without what changed, for changes that nobody made.
func uncompared(list []Activity) []Activity {
	list = slices.Clone(list)
	for i := range list {
		list[i].Changes = nil
	}
	return list
}

func (w *work) activityOf(call toolCall, r result) (Activity, bool) {
	if r.Server != nil {
		return Activity{Kind: ActivityKindServer, Text: "Used", Server: r.Server}, r.Server.Tool != ""
	}
	t, ok := w.tool(call.Function.Name)
	// Helpers that went out are there already. A call for them that is wrong comes again.
	if !ok || t.Did == "" || t.Name == askHelpers.Name || t.Name == askAdvanced.Name {
		return Activity{}, false
	}
	if t.Name == runPython.Name {
		return w.pythonActivity(call, r)
	}
	if t.Name == screenItems.Name {
		return w.screenActivity(call, r)
	}
	if t.Name == "use_skill" {
		if r.Failed {
			return Activity{}, false
		}
		var loaded struct {
			Name  string `json:"name"`
			Title string `json:"title"`
			Path  string `json:"path"`
		}
		_ = json.Unmarshal([]byte(r.Content), &loaded)
		if loaded.Path == "" {
			return Activity{Kind: ActivityKindRead, Text: "Looked at the skills"}, true
		}
		return Activity{Kind: ActivityKindSkill, Text: t.Did, Note: cmp.Or(loaded.Title, loaded.Name), Path: loaded.Path}, true
	}
	if t.Name == controlApp.Name {
		return w.appActivity(call, r)
	}
	if t.Name == readMemory.Name {
		var line struct {
			Text string `json:"text"`
		}
		_ = json.Unmarshal([]byte(r.Content), &line)
		return Activity{Kind: ActivityKindRead, Text: t.Did, Note: line.Text}, !r.Failed
	}
	var args struct {
		Chat   string `json:"chat"`
		Query  string `json:"query"`
		Regex  string `json:"pattern"`
		Citing string `json:"citing"`
		Tag    string `json:"tag"`
		URL    string `json:"url"`
		Path   string `json:"path"`
		ID     string `json:"id"`
	}
	// The names differ from tool to tool, and those of others are of no interest.
	_ = json.Unmarshal([]byte(call.Function.Arguments), &args)
	var found struct {
		Picture
		Path  string `json:"path"`
		Entry struct {
			Path string `json:"path"`
		} `json:"entry"`
		Title   string `json:"title"`
		Of      string `json:"of"`
		URL     string `json:"url"`
		Results []any  `json:"results"`
		Hits    []any  `json:"hits"`
		Matches []any  `json:"matches"`
		Chats   []any  `json:"chats"`
		Files   []struct {
			Matches []any `json:"matches"`
		} `json:"files"`
	}
	_ = json.Unmarshal([]byte(r.Content), &found)

	if t.Name == searchChats.Name && (args.Chat != "" || args.Query == "") {
		one := Activity{Kind: ActivityKindRead, Text: "Looked at the latest chats", Note: found.Title}
		switch args.Chat {
		case "":
		case thisChat:
			one.Text = "Looked back in this chat"
		default:
			one.Text = "Read a chat"
		}
		return one, !r.Failed
	}
	one := Activity{Kind: ActivityKindRead, Text: t.Did, Query: cmp.Or(args.Query, args.Regex)}
	if one.Query == "" && args.Tag != "" {
		one.Query = "#" + args.Tag
	}
	if one.Query == "" && found.Of != "" {
		if one.Query = found.Of; args.Citing != "" {
			one.Text = "Looked up papers that cite"
		} else {
			one.Text = "Looked up the references of"
		}
	}
	web := slices.Contains(t.Needs, tools.Web)
	if tools.OnTheWeb(args.Path) {
		args.URL, args.Path = args.Path, ""
	}
	switch {
	case t.Name == makePicture.Name:
		one.Kind, one.Picture = ActivityKindPicture, &found.Picture
	case t.Changes || t.Name == saveFile.Name:
		one.Kind = ActivityKindWrite
		one.Saved, _ = savedNow(t, r)
	case one.Query != "":
		one.Kind = ActivityKindSearch
	case web:
		one.Kind = ActivityKindWeb
	}
	if r.Failed {
		// The model tries a change again, and looks elsewhere in the vault. A page
		// that can't be read is good to know.
		if !web {
			return Activity{}, false
		}
		one.Note = "Failed"
	}
	switch {
	case t.Name == downloads && !r.Failed:
		web = false // The file is what counts now.
	case web && args.URL != "":
		if one.URL, one.Note = args.URL, cmp.Or(one.Note, found.Title); found.URL != "" {
			one.URL = found.URL
		}
	case one.Query != "" && !r.Failed:
		n := len(found.Results) + len(found.Hits) + len(found.Matches) + len(found.Chats)
		for _, file := range found.Files {
			n += max(1, len(file.Matches))
		}
		if one.Note = fmt.Sprintf("%d results", n); n == 1 {
			one.Note = "1 result"
		}
	}
	if t.Name == "grep" {
		one.URL = args.URL
	}
	if !web && t.Name != "help" {
		var id string
		one.Path, id = w.fileOf(cmp.Or(found.Path, found.Entry.Path, args.Path, args.ID))
		if d := w.drafts[id]; one.Kind == ActivityKindWrite && d != nil && len(d.edits) > 0 {
			one.file = id
		}
	}
	return one, true
}

// fileOf is where a file is that a call names in one of several ways, and its ID.
func (w *work) fileOf(ref string) (path, id string) {
	if ref == "" {
		return "", ""
	}
	c := tools.Call{Files: w.staged, Note: w.noteID()}
	if doc, err := c.Find(tools.Target{Ref: ref, State: tools.InPlace}); err == nil {
		return doc.Path, doc.ID
	}
	return ref, ""
}

// doing is what the owner sees while a call runs.
func doing(t tools.Tool, call toolCall) string {
	var args struct {
		URL     string `json:"url"`
		Source  string `json:"source"`
		Purpose string `json:"purpose"`
		Name    string `json:"name"`
	}
	if t.Name == "use_skill" && json.Unmarshal([]byte(call.Function.Arguments), &args) == nil {
		if name := strings.TrimPrefix(strings.TrimSpace(args.Name), "/"); name != "" {
			return "Loading skill " + shorten(name, 60) + "…"
		}
	}
	if t.Name == runPython.Name && json.Unmarshal([]byte(call.Function.Arguments), &args) == nil {
		if purpose := strings.TrimSpace(args.Purpose); purpose != "" {
			return "Running Python: " + shorten(purpose, 60) + "…"
		}
	}
	if t.Name == screenItems.Name && json.Unmarshal([]byte(call.Function.Arguments), &args) == nil {
		if purpose := strings.TrimSpace(args.Purpose); purpose != "" {
			return "Screening: " + shorten(purpose, 60) + "…"
		}
	}
	if t.Name == makePicture.Name && json.Unmarshal([]byte(call.Function.Arguments), &args) == nil && args.Source != "" {
		return "Changing a picture…"
	}
	if t.Name == "open_url" && json.Unmarshal([]byte(call.Function.Arguments), &args) == nil {
		if at, err := url.Parse(args.URL); err == nil && at.Hostname() != "" {
			return "Reading " + strings.TrimPrefix(at.Hostname(), "www.") + "…"
		}
	}
	return t.Activity
}
