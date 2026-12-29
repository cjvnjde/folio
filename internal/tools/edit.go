package tools

import (
	"regexp"
	"strings"

	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/vault"
)

type createArgs struct {
	Path string `json:"path" jsonschema:"Path of the new note from the root of the vault, ending in .md"`
	Text string `json:"text" jsonschema:"Its Markdown"`
}

var createNote = Define(Tool{
	Name:        "create_note",
	Description: "Create a note. Folders that are missing on the way are created too. Call fill_template with the path first, in case the owner set a template for the folder. Never overwrites a file.",
	Activity:    "Writing a note…", Did: "Created", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in createArgs) (Fields, error) {
	to, err := c.destination(in.Path)
	if err != nil {
		return nil, err
	}
	if len(in.Text) > vault.MaxNoteBytes || strings.ContainsRune(in.Text, 0) {
		return nil, problem("invalid_text", "The text is too long or has a character that no note can have.")
	}
	return c.change("create_note", in, newFile, func(ch *Change) error {
		ch.Kind, ch.FileKind = vault.OpKindCreate, vault.KindNote
		ch.EntityID, ch.Path, ch.Text = newID("note", ch.OpID), to, in.Text
		return nil
	})
})

type pathArgs struct {
	Path string `json:"path" jsonschema:"Path from the root of the vault"`
}

var createFolder = Define(Tool{
	Name:        "create_folder",
	Description: "Create an empty folder. A new note needs none: create_note makes the folders of its path.",
	Activity:    "Making a folder…", Did: "Created", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in pathArgs) (Fields, error) {
	to, err := c.destination(in.Path)
	if err != nil {
		return nil, err
	}
	return c.change("create_folder", in, newFile, func(ch *Change) error {
		ch.Kind, ch.FileKind, ch.Path = vault.OpKindCreate, vault.KindFolder, to
		ch.EntityID = newID("folder", ch.OpID)
		return nil
	})
})

type textEdit struct {
	Expected    string `json:"expectedText" jsonschema:"Exact old text with its spaces and line breaks. It has to be there once, or give from. Quote text next to the place to insert something. Empty only if there is no text"`
	Replacement string `json:"replacement" jsonschema:"New text for it, or empty to delete it"`
	From        *int   `json:"from,omitempty" jsonschema:"Take the first place at or after this offset, for text that is there more than once"`
}

type patchArgs struct {
	refArgs
	Edits []textEdit `json:"edits" jsonschema:"All changes. They refer to the text before this call and can't overlap"`
}

const maxEdits = 128

var patchNote = Define(Tool{
	Name:        "patch_note",
	Description: "Change parts of a note or a text attachment, such as CSV or code, and leave the rest exactly as it is. All edits of a call are made together, or none if one of them doesn't fit.",
	Activity:    "Editing a note…", Did: "Edited", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in patchArgs) (Fields, error) {
	if len(in.Edits) == 0 || len(in.Edits) > maxEdits {
		return nil, problem("invalid_arguments", "Give 1 to 128 edits.")
	}
	return c.change("patch_note", in, Target{in.ID, TextInPlace}, func(ch *Change) error {
		var edits []Edit
		for _, e := range in.Edits {
			if ch.Before.Kind == vault.KindAsset {
				// The byte order mark of a file stays where it is.
				e.Expected, e.Replacement = strings.TrimPrefix(e.Expected, "\ufeff"), strings.TrimPrefix(e.Replacement, "\ufeff")
			}
			at, err := c.Locate(ch.Before, Quote{e.Expected, e.From})
			if err != nil {
				if p, ok := AsProblem(err); ok && len(in.Edits) > 1 {
					return &Problem{Code: p.Code, Message: p.Message, Details: Fields{"expectedText": e.Expected}}
				}
				return err
			}
			text := ch.Before.Text
			edits = append(edits, Edit{at, inPlaceOf(text[at.From:at.To], withBreaksOf(text, e.Expected), withBreaksOf(text, e.Replacement))})
		}
		if err := c.edit(ch, edits...); err != nil {
			return err
		}
		if ch.Before.Kind == vault.KindAsset {
			ch.Kind, ch.Path = vault.OpKindAsset, ch.Before.Path
			ch.Data, ch.Text = []byte(ch.Text), ""
		}
		return nil
	})
})

type writeArgs struct {
	refArgs
	Text string `json:"text" jsonschema:"The complete new Markdown"`
}

var writeNote = Define(Tool{
	Name:        "write_note",
	Description: "Replace the whole text of a note. Use patch_note for anything less.",
	Activity:    "Writing a note…", Did: "Edited", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in writeArgs) (Fields, error) {
	return c.change("write_note", in, Target{in.ID, NoteInPlace}, func(ch *Change) error {
		return c.edit(ch, Difference(ch.Before.Text, in.Text))
	})
})

// Difference is what lies between the common start and end of two texts.
func Difference(before, after string) Edit {
	from := 0
	for from < min(len(before), len(after)) && before[from] == after[from] {
		from++
	}
	end := 0
	for end < min(len(before), len(after))-from && before[len(before)-1-end] == after[len(after)-1-end] {
		end++
	}
	// Leave characters and line breaks whole on both sides.
	for !offset.Boundary(before, from) || !offset.Boundary(after, from) {
		from--
	}
	for !offset.Boundary(before, len(before)-end) || !offset.Boundary(after, len(after)-end) {
		end--
	}
	return Edit{Span{from, len(before) - end}, after[from : len(after)-end]}
}

type attachArgs struct {
	refArgs
	FileID string `json:"fileId" jsonschema:"ID or path of an attachment or another note"`
	Embed  bool   `json:"embed,omitempty" jsonschema:"Show the file in the note, as for a picture or canvas, instead of a link"`
	After  string `json:"after,omitempty" jsonschema:"Exact text that is there once, to insert it below the paragraph, list or table with that text. By default it goes to the end"`
	Top    bool   `json:"top,omitempty" jsonschema:"Insert it at the top, below properties and a first heading"`
}

var attachFile = Define(Tool{
	Name:        "attach_file",
	Description: "Put a link to a file, or the file itself, in a paragraph of its own in a note. The file doesn't have to be read for it.",
	Activity:    "Editing a note…", Did: "Added a file to", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in attachArgs) (Fields, error) {
	return c.change("attach_file", in, Target{in.ID, NoteInPlace}, func(ch *Change) error {
		doc := ch.Before
		file, err := c.file(in.FileID)
		if err != nil {
			return err
		}
		if file.ID == doc.ID {
			return problem("not_found", "A note can't show itself.")
		}
		at := len(doc.Text)
		if in.After != "" {
			place, err := c.Locate(doc, Quote{Text: in.After})
			if err != nil {
				return err
			}
			// Below the block that has the text, and not out of what the owner selected.
			at = blockEnd(doc.Text, place.From+len(strings.TrimRight(doc.Text[place.From:place.To], " \t\r\n")))
			for _, s := range c.Changes.Editable(doc.ID) {
				if s.From <= place.To && place.To <= s.To {
					at = min(at, s.To)
				}
			}
		} else if spans := c.Changes.Editable(doc.ID); len(spans) > 0 {
			at = spans[len(spans)-1].To
			if in.Top {
				// The selection can start with the properties of the note.
				at = min(max(top(doc.Text), spans[0].From), spans[0].To)
			}
		} else if in.Top {
			at = top(doc.Text)
		}
		link := links.Markdown(doc.Path, file.Path)
		if in.Embed {
			link = "!" + link
		}
		ch.RequiredEntry = &file
		return c.edit(ch, Edit{Span{at, at}, paragraph(doc.Text, at, link)})
	})
})

var headingLine = regexp.MustCompile(`^ {0,3}#{1,6}(?:[ \t]|$)`)

// top is where a note starts for its reader: below its properties, and below a
// heading that comes first.
func top(text string) int {
	at := links.Frontmatter(text)
	first := len(text) - len(strings.TrimLeft(text[at:], " \t\r\n"))
	if line, _, _ := strings.Cut(text[first:], "\n"); headingLine.MatchString(line) {
		return blockEnd(text, first)
	}
	return at
}

// blockEnd is where the paragraph, list or table at a position ends: at the end of
// the last line before an empty one. A heading ends with its own line, and code with
// its fence.
func blockEnd(text string, at int) int {
	if end := codeEnd(text, at); end > 0 {
		return end
	}
	for {
		stop := strings.IndexByte(text[at:], '\n')
		if stop < 0 {
			return len(text)
		}
		end := at + stop
		line := strings.TrimSuffix(text[strings.LastIndexByte(text[:at], '\n')+1:end], "\r")
		next, _, _ := strings.Cut(text[end+1:], "\n")
		if headingLine.MatchString(line) || strings.TrimSpace(next) == "" {
			return strings.LastIndexByte(text[:at], '\n') + 1 + len(line)
		}
		at = end + 1
	}
}

var codeFence = regexp.MustCompile("^ {0,3}(`{3,}|~{3,})(.*)$")

// codeEnd is where the block of code with a position ends, or 0 if it is in none.
func codeEnd(text string, at int) int {
	start, fence, inside := 0, "", false
	for line := range strings.Lines(text) {
		end := start + len(strings.TrimRight(line, "\r\n"))
		if m := codeFence.FindStringSubmatch(text[start:end]); m != nil {
			if fence == "" {
				if m[1][0] == '~' || !strings.Contains(m[2], "`") {
					fence = m[1]
				}
			} else if strings.HasPrefix(m[1], fence) && strings.TrimSpace(m[2]) == "" {
				if inside || start <= at && at <= end {
					return end
				}
				fence = ""
			}
		}
		inside = inside || fence != "" && start <= at && at <= end
		if start += len(line); start > at && !inside {
			return 0
		}
	}
	if inside {
		return len(strings.TrimRight(text, "\r\n"))
	}
	return 0
}

// paragraph sets a text apart from what is before and after it.
func paragraph(note string, at int, text string) string {
	eol := eolOf(note)
	gap := func(text string, has func(string, string) bool) string {
		if text == "" || has(text, eol+eol) {
			return ""
		}
		if has(text, eol) {
			return eol
		}
		return eol + eol
	}
	before, after := note[:at], note[at:]
	text = gap(before, strings.HasSuffix) + text + gap(after, strings.HasPrefix)
	if after == "" && strings.HasSuffix(before, eol) {
		text += eol
	}
	return text
}

type moveArgs struct {
	refArgs
	Path string `json:"path" jsonschema:"The full new path from the root of the vault"`
}

var moveEntry = Define(Tool{
	Name:        "move_entry",
	Description: "Move or rename a note, attachment or folder. Links to it keep working. Folders that are missing on the way are created. Never overwrites a file.",
	Activity:    "Moving a file…", Did: "Moved a file to", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in moveArgs) (Fields, error) {
	to, err := c.destination(in.Path)
	if err != nil {
		return nil, err
	}
	return c.change("move_entry", in, Target{in.ID, InPlace}, func(ch *Change) error {
		if ch.Before.Path == c.Folder {
			return problem("invalid_destination", "This folder can't be moved.")
		}
		ch.Kind, ch.Path = vault.OpKindMove, to
		return nil
	})
})

type copyArgs struct {
	Path     string `json:"path" jsonschema:"Path of the copy from the root of the vault"`
	Source   string `json:"sourceId" jsonschema:"ID or path of a note or attachment"`
	Revision int64  `json:"sourceRevision,omitempty" jsonschema:"Copy it only if it is still at this revision"`
}

var duplicateFile = Define(Tool{
	Name:        "duplicate_file",
	Description: "Copy a note or attachment to a new path, also out of a ZIP.",
	Activity:    "Copying a file…", Did: "Made a copy as", Needs: []Scope{Write, Read}, Changes: true,
}, func(c *Call, in copyArgs) (Fields, error) {
	to, err := c.destination(in.Path)
	if err != nil {
		return nil, err
	}
	var open []packedLink
	out, err := c.change("duplicate_file", in, newFile, func(ch *Change) error {
		if file, ok, err := c.unzipped(in.Source); err != nil {
			return err
		} else if ok {
			open, err = c.takeOut(ch, file, to)
			return err
		}
		file, err := c.file(in.Source)
		if err != nil {
			return err
		}
		if in.Revision != 0 && file.Revision != in.Revision {
			return problem("stale_revision", "The file changed. Look at it again.")
		}
		ch.EntityID = newID("copy", ch.OpID)
		ch.Path, ch.RequiredEntry = to, &file
		if file.Kind != vault.KindNote {
			ch.Kind, ch.Copy = vault.OpKindAsset, &file
			return nil
		}
		doc, err := c.note(file.ID)
		if err != nil {
			return err
		}
		ch.Kind, ch.FileKind, ch.Text = vault.OpKindCreate, vault.KindNote, doc.Text
		return nil
	})
	if len(open) > 0 && err == nil {
		out["linksIntoZip"] = open
	}
	return out, err
})

type trashArgs struct {
	refArgs
	Recursive bool `json:"recursive,omitempty" jsonschema:"Also move a folder with everything in it"`
}

var trash = Define(Tool{
	Name:        "trash",
	Description: "Move a note, attachment or folder to the trash. restore brings it back.",
	Activity:    "Moving a file to the trash…", Did: "Moved to the trash:", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in trashArgs) (Fields, error) {
	return c.change("trash", in, Target{in.ID, InPlace}, func(ch *Change) error {
		e := ch.Before.Entry
		if e.Path == c.Folder {
			return problem("invalid_destination", "This folder can't be moved.")
		}
		if e.Kind == vault.KindFolder && !in.Recursive {
			entries, _ := c.Files.Tree()
			for _, child := range entries {
				if !child.Deleted && child.ID != e.ID && Inside(e.Path, child.Path) {
					return problem("folder_not_empty", "The folder has files. Set recursive if the owner wants to delete them too.")
				}
			}
		}
		ch.Kind, ch.Recursive = vault.OpKindTrash, in.Recursive
		return nil
	})
})

type restoreArgs struct {
	ID string `json:"id" jsonschema:"ID from list_trash"`
}

var restore = Define(Tool{
	Name:        "restore",
	Description: "Bring a file or folder back from the trash, a folder with what was deleted with it.",
	Activity:    "Restoring a file…", Did: "Restored", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in restoreArgs) (Fields, error) {
	return c.change("restore", in, Target{in.ID, InTrash}, func(ch *Change) error {
		ch.Kind = vault.OpKindRestore
		return nil
	})
})

type versionArgs struct {
	refArgs
	Revision int64 `json:"revision" jsonschema:"Revision of an older version from history"`
}

var restoreVersion = Define(Tool{
	Name:        "restore_version",
	Description: "Go back to an older version of a note or attachment. The versions since then stay in the history.",
	Activity:    "Restoring a version…", Did: "Restored a version of", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in versionArgs) (Fields, error) {
	return c.change("restore_version", in, Target{in.ID, InPlace}, func(ch *Change) error {
		if in.Revision <= 0 || in.Revision >= ch.Before.Revision || ch.Before.Kind == vault.KindFolder {
			return problem("invalid_revision", "Give the revision of an older version from history.")
		}
		rows, err := c.Files.History(ch.Before.ID, in.Revision+1, 1)
		if err != nil || len(rows) == 0 || rows[0].Revision != in.Revision || rows[0].Path == "" {
			return problem("not_found", "There is no such version. See history.")
		}
		ch.Kind, ch.RestoreRevision = vault.OpKindRestore, in.Revision
		if ch.Before.Kind == vault.KindNote {
			ch.Text = rows[0].Text
		}
		return nil
	})
})
