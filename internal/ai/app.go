package ai

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"fmt"
	"regexp"
	"slices"
	"strings"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// control_app drives the owner's open Folio browser UI once the run finishes:
// navigating to notes, files, folders, chats or dialogs, jumping to a place,
// opening Find, exporting a note as PDF, or changing view and app preferences.
// Only the assistant has it; external MCP agents have no browser UI to drive.
var controlApp = tools.DefineWith(tools.Tool{
	Name: "control_app",
	Description: "Control the owner's Folio app: open a note, file, folder, chat or dialog, " +
		"jump to a place, open Find, export a note as PDF, or change layout, panels or appearance/editor settings.",
	Activity: "Updating the app…", Did: "Opened", Needs: []tools.Scope{tools.Read}, Changes: true,
}, controlAppSchema(), func(c *tools.Call, in controlAppArgs) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok {
		return nil, problem("unsupported", "App controls work only in the Folio app.")
	}
	return r.controlApp(c, in)
})

type controlAppArgs struct {
	ID           string  `json:"id,omitempty"`
	Heading      string  `json:"heading,omitempty"`
	Line         int     `json:"line,omitempty"`
	Quote        string  `json:"quote,omitempty"`
	From         *int    `json:"from,omitempty"`
	Page         int     `json:"page,omitempty"`
	Place        string  `json:"place,omitempty"`
	Comment      string  `json:"comment,omitempty"`
	Chat         string  `json:"chat,omitempty"`
	Dialog       string  `json:"dialog,omitempty"`
	Section      string  `json:"section,omitempty"`
	Find         *string `json:"find,omitempty"`
	ExportPDF    bool    `json:"exportPdf,omitempty"`
	Source       *bool   `json:"source,omitempty"`
	Sidebar      *bool   `json:"sidebar,omitempty"`
	Outline      *bool   `json:"outline,omitempty"`
	Panel        string  `json:"panel,omitempty"`
	ChatPlace    string  `json:"chatPlace,omitempty"`
	Theme        string  `json:"theme,omitempty"`
	FontSize     *int    `json:"fontSize,omitempty"`
	ContentWidth string  `json:"contentWidth,omitempty"`
	RevealMarkup *bool   `json:"revealMarkup,omitempty"`
	Invisibles   *bool   `json:"invisibles,omitempty"`
	Spelling     *bool   `json:"spelling,omitempty"`
	NoteSpelling *bool   `json:"noteSpelling,omitempty"`
}

func controlAppSchema() *jsonschema.Schema {
	var s jsonschema.Schema
	if err := json.Unmarshal([]byte(`{"type":"object","additionalProperties":false,"properties":{
  "id":{"type":"string","description":"Note, file or folder path/ID"},
  "heading":{"type":"string","description":"Heading or ^block"},
  "line":{"type":"integer","minimum":1},
  "quote":{"type":"string","description":"Text to highlight"},
  "from":{"type":"integer","minimum":0,"description":"Offset for quote"},
  "page":{"type":"integer","minimum":1,"description":"Page/slide/sheet/chapter"},
  "place":{"type":"string","description":"Cell or canvas shape IDs"},
  "comment":{"type":"string","description":"Thread ID"},
  "chat":{"type":"string","description":"Chat ID or new"},
  "dialog":{"type":"string","enum":["settings","trash","search","tasks","skills","none"]},
  "section":{"type":"string","description":"Settings area/name or #tag/query"},
  "find":{"type":"string","description":"Find query (empty for blank)"},
  "exportPdf":{"type":"boolean"},
  "source":{"type":"boolean","description":"Source vs Live Preview"},
  "sidebar":{"type":"boolean"},
  "outline":{"type":"boolean"},
  "panel":{"type":"string","enum":["backlinks","history","comments","chat","none"]},
  "chatPlace":{"type":"string","enum":["beside","over","fullscreen","minimized"]},
  "theme":{"type":"string","enum":["light","dark","system"]},
  "fontSize":{"type":"integer","minimum":0,"maximum":24,"description":"0 default or 12-24"},
  "contentWidth":{"type":"string","enum":["narrow","medium","wide"]},
  "revealMarkup":{"type":"boolean"},
  "invisibles":{"type":"boolean"},
  "spelling":{"type":"boolean"},
  "noteSpelling":{"type":"boolean"}
}}`), &s); err != nil {
		panic(err)
	}
	return &s
}

// stagedUI keeps a browser UI action alongside the staged vault ID of its target
// (if any) so renames or deletions later in the same run stay consistent.
type stagedUI struct {
	action   UIAction
	stagedID string
}

var (
	validDialogs    = []string{"settings", "trash", "search", "tasks", "skills", "none"}
	validPanels     = []string{"backlinks", "history", "comments", "chat", "none"}
	validChatPlaces = []string{"beside", "over", "fullscreen", "minimized"}
	validThemes     = []string{"light", "dark", "system"}
	validWidths     = []string{"narrow", "medium", "wide"}
	blockAnchorRe   = regexp.MustCompile(`^\^[\w-]+$`)
)

func (r recorder) controlApp(c *tools.Call, in controlAppArgs) (tools.Fields, error) {
	if in.Dialog != "" && !slices.Contains(validDialogs, in.Dialog) {
		return nil, problem("invalid_arguments", "Unknown dialog.")
	}
	if in.Section != "" && in.Dialog != "settings" && in.Dialog != "search" {
		return nil, problem("invalid_arguments", "section only applies when dialog is settings or search.")
	}
	if in.From != nil && in.Quote == "" {
		return nil, problem("invalid_arguments", "from requires quote.")
	}
	hasTarget := in.ID != ""
	hasNoteJump := in.Heading != "" || in.Comment != ""
	hasFileJump := in.Page > 0 || in.Place != ""
	hasCommonJump := in.Line > 0 || in.Quote != ""
	hasJump := hasNoteJump || hasFileJump || hasCommonJump
	hasLayout := in.Source != nil || in.Sidebar != nil || in.Outline != nil || in.Panel != "" || in.ChatPlace != ""
	hasPrefs := in.Theme != "" || in.FontSize != nil || in.ContentWidth != "" || in.RevealMarkup != nil || in.Invisibles != nil || in.Spelling != nil || in.NoteSpelling != nil
	hasTrigger := in.Find != nil || in.ExportPDF
	if !hasTarget && !hasJump && in.Chat == "" && in.Dialog == "" && !hasLayout && !hasPrefs && !hasTrigger {
		return nil, problem("invalid_arguments", "Give at least one action to perform.")
	}
	if in.ID != "" && in.Chat != "" {
		return nil, problem("invalid_arguments", "Pass either id or chat, not both.")
	}
	if len(in.Section) > 256 {
		return nil, problem("invalid_arguments", "section is too long.")
	}
	if in.Panel != "" && !slices.Contains(validPanels, in.Panel) {
		return nil, problem("invalid_arguments", "Unknown panel.")
	}
	if in.ChatPlace != "" && !slices.Contains(validChatPlaces, in.ChatPlace) {
		return nil, problem("invalid_arguments", "Unknown chatPlace.")
	}
	if in.Theme != "" && !slices.Contains(validThemes, in.Theme) {
		return nil, problem("invalid_arguments", "Unknown theme.")
	}
	if in.FontSize != nil && (*in.FontSize < 0 || (*in.FontSize > 0 && *in.FontSize < 12) || *in.FontSize > 24) {
		return nil, problem("invalid_arguments", "fontSize must be 0 for default, or between 12 and 24.")
	}
	if in.ContentWidth != "" && !slices.Contains(validWidths, in.ContentWidth) {
		return nil, problem("invalid_arguments", "Unknown contentWidth.")
	}
	if in.Find != nil && len(*in.Find) > 512 {
		return nil, problem("invalid_arguments", "find query is too long.")
	}
	if len(in.Quote) > 2048 || len(in.Place) > 512 || len(in.Heading) > 512 {
		return nil, problem("invalid_arguments", "Jump target is too long.")
	}

	action := UIAction{
		Dialog:       in.Dialog,
		Section:      strings.TrimSpace(in.Section),
		Find:         in.Find,
		ExportPDF:    in.ExportPDF,
		Source:       in.Source,
		Sidebar:      in.Sidebar,
		Outline:      in.Outline,
		Panel:        in.Panel,
		ChatPlace:    in.ChatPlace,
		Theme:        in.Theme,
		FontSize:     in.FontSize,
		ContentWidth: in.ContentWidth,
		RevealMarkup: in.RevealMarkup,
		Invisibles:   in.Invisibles,
		Spelling:     in.Spelling,
		NoteSpelling: in.NoteSpelling,
	}
	out := tools.Fields{"ok": true}
	var stagedID string

	// Resolve chat navigation if requested.
	if in.Chat != "" {
		if hasJump || in.ExportPDF || in.NoteSpelling != nil {
			return nil, problem("invalid_arguments", "Jump targets, exportPdf and noteSpelling do not apply when opening a chat.")
		}
		if in.Chat == "new" {
			action.Chat = "new"
			out["chat"] = "new"
		} else {
			if r.findChat == nil {
				return nil, problem("unsupported", "Chats cannot be opened here.")
			}
			info, ok, err := r.findChat(c.Context, in.Chat)
			if err != nil {
				return nil, err
			}
			if !ok {
				return nil, problem("not_found", "There is no such chat. Find its id with search_chats.")
			}
			action.Chat = info.ID
			action.ChatDocumentID = info.DocumentID
			action.ChatFolder = info.Folder
			out["chat"] = info.ID
			out["title"] = info.Title
		}
	}

	// Resolve note, file or folder target (explicit id, or implicit open note/file).
	ref := in.ID
	if ref == "" && (hasJump || in.ExportPDF || in.NoteSpelling != nil) {
		switch {
		case hasFileJump && r.openFile != "":
			ref = r.openFile
		case r.page != "" && !hasFileJump:
			ref = r.page
		case r.openFile != "" && !hasNoteJump && !in.ExportPDF && in.NoteSpelling == nil:
			ref = r.openFile
		case r.page != "":
			return nil, problem("invalid_arguments", "Give id for the file to open.")
		default:
			return nil, problem("invalid_arguments", "No note or file is open. Give id.")
		}
	}
	if in.Find != nil && ref == "" && r.page == "" && r.openFile == "" {
		return nil, problem("invalid_arguments", "No note or file is open to search in. Give id too.")
	}
	if (in.Panel == "backlinks" || in.Panel == "comments" || in.Panel == "history") && ref == "" && r.page == "" && r.openFile == "" {
		return nil, problem("invalid_arguments", "Open a note first to show its "+in.Panel+".")
	}

	if ref != "" {
		found, err := c.Find(tools.Target{Ref: ref, State: tools.InPlace})
		if err != nil {
			return nil, err
		}
		e := found.Entry
		stagedID = e.ID
		action.Path = e.Path
		if known, ok := r.docs.Lookup(e.ID); ok {
			action.EntryID = known.ID
		}
		out["path"] = e.Path

		switch e.Kind {
		case vault.KindFolder:
			if hasJump || in.ExportPDF || in.Find != nil || in.NoteSpelling != nil {
				return nil, problem("invalid_arguments", "A folder can only be revealed in the sidebar.")
			}
			action.Folder = true
			out["kind"] = "folder"

		case vault.KindNote:
			if hasFileJump {
				return nil, problem("invalid_arguments", "page and place only apply to files, not notes.")
			}
			noteJumps := 0
			for _, set := range []bool{in.Heading != "", in.Line > 0, in.Quote != "", in.Comment != ""} {
				if set {
					noteJumps++
				}
			}
			if noteJumps > 1 {
				return nil, problem("invalid_arguments", "Give at most one of heading, line, quote or comment.")
			}
			if noteJumps > 0 {
				doc, err := c.Files.Read(e.ID)
				if err != nil {
					return nil, err
				}
				switch {
				case in.Heading != "":
					canonical, err := matchHeading(doc.Text, in.Heading, doc.Path)
					if err != nil {
						return nil, err
					}
					action.Heading = canonical
					out["heading"] = canonical
				case in.Line > 0:
					lines := countLines(doc.Text)
					if in.Line > lines {
						return nil, problem("out_of_range", fmt.Sprintf("%s has only %d lines.", doc.Path, lines))
					}
					action.Line = in.Line
					out["line"] = in.Line
				case in.Quote != "":
					at, err := c.Locate(doc, tools.Quote{Text: in.Quote, From: in.From})
					if err != nil {
						return nil, err
					}
					from := offset.UTF16(doc.Text[:at.From])
					to := offset.UTF16(doc.Text[:at.To])
					action.Quote = doc.Text[at.From:at.To]
					action.From = &from
					action.To = &to
					out["from"] = from
				case in.Comment != "":
					if !slices.ContainsFunc(doc.Threads, func(t vault.Thread) bool { return t.ID == in.Comment }) {
						return nil, problem("not_found", "There is no comment "+in.Comment+" in "+doc.Path+". See list_threads.")
					}
					action.Comment = in.Comment
					out["comment"] = in.Comment
				}
			}
			out["kind"] = "note"

		case vault.KindAsset:
			if hasNoteJump {
				return nil, problem("invalid_arguments", "heading and comment only apply to notes.")
			}
			if in.ExportPDF {
				return nil, problem("invalid_arguments", "Only notes can be exported as PDF.")
			}
			if in.NoteSpelling != nil {
				return nil, problem("invalid_arguments", "Only notes have per-note spell check.")
			}
			action.Line = in.Line
			action.Quote = strings.TrimSpace(in.Quote)
			action.Page = in.Page
			action.Place = strings.TrimSpace(in.Place)
			out["kind"] = "asset"
		}
	}

	r.ui = append(r.ui, stagedUI{action: action, stagedID: stagedID})
	return out, nil
}

// uiActions returns the browser UI actions for the finished run, updating paths
// for files moved later in the run and dropping targets that were trashed.
func (c *changes) uiActions() []UIAction {
	if len(c.ui) == 0 {
		return nil
	}
	out := make([]UIAction, 0, len(c.ui))
	for _, item := range c.ui {
		a := item.action
		if item.stagedID != "" {
			e, ok := c.entries[item.stagedID]
			if !ok || e.Deleted {
				continue
			}
			a.Path = e.Path
		}
		out = append(out, a)
	}
	return out
}

func countLines(text string) int {
	if text == "" {
		return 1
	}
	return 1 + strings.Count(strings.TrimSuffix(text, "\n"), "\n")
}

// matchHeading checks that a heading or ^block exists in a note and returns the anchor that
// the browser finds it by. A model can know a heading by its title, with or without its
// Markdown, or by its anchor in a link.
func matchHeading(text, want, path string) (string, error) {
	name := strings.TrimSpace(strings.TrimLeft(strings.TrimSpace(want), "#"))
	if name == "" {
		return "", problem("invalid_arguments", "Give a heading title or ^block ID.")
	}
	if blockAnchorRe.MatchString(name) {
		re := regexp.MustCompile(`(?m)(?:^|[ \t])` + regexp.QuoteMeta(name) + `[ \t]*\r?$`)
		if re.MatchString(text) {
			return name, nil
		}
		return "", problem("not_found", "There is no block "+name+" in "+path+".")
	}
	headings, slug := links.Headings(text), links.HeadingSlugs()
	slugs := make([]string, len(headings))
	for i, h := range headings {
		slugs[i] = slug(h.Text)
	}
	stem := links.HeadingSlug(name)
	// The closest match counts, and not the first heading that is a little like it.
	for _, is := range []func(i int) bool{
		func(i int) bool { return slugs[i] == name },
		func(i int) bool { return links.Fold(headings[i].Text) == links.Fold(name) },
		func(i int) bool { return links.Fold(plainHeading(headings[i].Text)) == links.Fold(plainHeading(name)) },
		func(i int) bool { return stem != "" && links.HeadingSlug(headings[i].Text) == stem },
	} {
		for i, h := range headings {
			if !is(i) {
				continue
			}
			if slugs[i] != links.HeadingSlug(h.Text) {
				return slugs[i], nil // Another heading before it has the same title.
			}
			return h.Text, nil
		}
	}
	return "", problem("not_found", "There is no heading "+want+" in "+path+". See outline.")
}

func plainHeading(title string) string {
	cleaned := strings.NewReplacer("*", "", "_", "", "`", "").Replace(links.Form(title))
	return strings.Join(strings.Fields(cleaned), " ")
}

// findChat looks up an existing conversation by ID (or chat link) so control_app
// can validate it and supply its owning note/folder to the browser.
func (s *Service) findChat(ctx context.Context, raw string) (ChatInfo, bool, error) {
	id := strings.TrimSpace(raw)
	if _, after, ok := strings.Cut(id, "#chat-"); ok {
		id = after
	}
	id = strings.TrimPrefix(id, "/chat/")
	id, _, _ = strings.Cut(id, "?")
	if !vault.ValidID(id) {
		return ChatInfo{}, false, nil
	}
	list, err := s.chats(ctx, "", "")
	if err != nil {
		return ChatInfo{}, false, errHistory
	}
	for _, c := range list {
		if c.ID == id {
			return c, true, nil
		}
	}
	return ChatInfo{}, false, nil
}

// appActivity formats a human-readable activity row for a control_app call.
func (w *work) appActivity(call toolCall, r result) (Activity, bool) {
	if r.Failed {
		return Activity{}, false
	}
	var in controlAppArgs
	_ = json.Unmarshal([]byte(call.Function.Arguments), &in)
	var got struct {
		Path    string `json:"path"`
		Kind    string `json:"kind"`
		Heading string `json:"heading"`
		Line    int    `json:"line"`
		Chat    string `json:"chat"`
		Title   string `json:"title"`
	}
	_ = json.Unmarshal([]byte(r.Content), &got)

	path, _ := w.fileOf(cmp.Or(got.Path, in.ID))

	// Primary action takes the headline; additional toggles/settings go into Note.
	var details []string
	if got.Heading != "" {
		details = append(details, "#"+got.Heading)
	} else if got.Line > 0 {
		details = append(details, fmt.Sprintf("line %d", got.Line))
	} else if in.Page > 0 {
		details = append(details, fmt.Sprintf("page %d", in.Page))
	} else if in.Place != "" {
		details = append(details, in.Place)
	} else if in.Comment != "" {
		details = append(details, "comment")
	}

	var changes []string
	if in.Theme != "" {
		changes = append(changes, in.Theme+" theme")
	}
	if in.FontSize != nil {
		if *in.FontSize == 0 {
			changes = append(changes, "default font size")
		} else {
			changes = append(changes, fmt.Sprintf("%d px font", *in.FontSize))
		}
	}
	if in.ContentWidth != "" {
		changes = append(changes, in.ContentWidth+" width")
	}
	if in.Source != nil {
		if *in.Source {
			changes = append(changes, "source mode")
		} else {
			changes = append(changes, "live preview")
		}
	}
	if in.Sidebar != nil {
		if *in.Sidebar {
			changes = append(changes, "show sidebar")
		} else {
			changes = append(changes, "hide sidebar")
		}
	}
	if in.Outline != nil {
		if *in.Outline {
			changes = append(changes, "show contents")
		} else {
			changes = append(changes, "hide contents")
		}
	}
	if in.Panel != "" {
		if in.Panel == "none" {
			changes = append(changes, "close panel")
		} else {
			changes = append(changes, in.Panel)
		}
	}
	if in.ChatPlace != "" {
		changes = append(changes, "chat "+in.ChatPlace)
	}
	if in.RevealMarkup != nil {
		if *in.RevealMarkup {
			changes = append(changes, "reveal Markdown on")
		} else {
			changes = append(changes, "reveal Markdown off")
		}
	}
	if in.Invisibles != nil {
		if *in.Invisibles {
			changes = append(changes, "invisibles on")
		} else {
			changes = append(changes, "invisibles off")
		}
	}
	if in.Spelling != nil {
		if *in.Spelling {
			changes = append(changes, "spelling on")
		} else {
			changes = append(changes, "spelling off")
		}
	}
	if in.NoteSpelling != nil {
		if *in.NoteSpelling {
			changes = append(changes, "note spelling on")
		} else {
			changes = append(changes, "note spelling off")
		}
	}

	switch {
	case in.ExportPDF:
		return Activity{Kind: ActivityKindApp, Text: "Exported as PDF", Path: path, Note: strings.Join(changes, ", ")}, true
	case got.Chat == "new":
		return Activity{Kind: ActivityKindApp, Text: "Started a new chat", Note: strings.Join(changes, ", ")}, true
	case got.Chat != "":
		return Activity{Kind: ActivityKindApp, Text: "Opened chat", Note: cmp.Or(got.Title, got.Chat)}, true
	case in.Find != nil && path == "":
		return Activity{Kind: ActivityKindSearch, Text: "Opened Find", Query: *in.Find, Note: strings.Join(changes, ", ")}, true
	case path != "":
		verb := "Opened"
		if got.Kind == "folder" {
			verb = "Revealed"
		}
		if in.Find != nil && *in.Find != "" {
			details = append(details, fmt.Sprintf("find %q", *in.Find))
		}
		details = append(details, changes...)
		return Activity{Kind: ActivityKindApp, Text: verb, Path: path, Note: strings.Join(details, ", ")}, true
	case in.Dialog != "":
		if in.Dialog == "none" {
			return Activity{Kind: ActivityKindApp, Text: "Closed dialog", Note: strings.Join(changes, ", ")}, true
		}
		label := strings.ToUpper(in.Dialog[:1]) + in.Dialog[1:]
		if in.Dialog == "tasks" {
			label = "Automations"
		}
		if in.Section != "" {
			label += " → " + in.Section
		}
		if len(changes) > 0 {
			label += ", " + strings.Join(changes, ", ")
		}
		return Activity{Kind: ActivityKindApp, Text: "Opened", Note: label}, true
	default:
		return Activity{Kind: ActivityKindApp, Text: "Updated app view", Note: strings.Join(changes, ", ")}, true
	}
}
