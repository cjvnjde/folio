package tools

import (
	"fmt"
	"net/url"
	"slices"
	"strings"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/merge"
	"folio/internal/offset"
	"folio/internal/vault"
)

type listArgs struct {
	Folder string `json:"folder,omitempty" jsonschema:"Path of a folder, by default everything"`
	Offset int    `json:"offset,omitempty" jsonschema:"nextOffset of the page before"`
}

type refArgs struct {
	ID string `json:"id" jsonschema:"ID, exact path from the root of the vault, or copied Folio link"`
}

type refPageArgs struct {
	refArgs
	Offset int `json:"offset,omitempty" jsonschema:"nextOffset of the page before"`
}

var list = Define(Tool{
	Name:        "list",
	Description: "List files and folders with everything in them, and when each was last edited. Every other tool takes the paths and IDs.",
	Activity:    "Looking at the files…", Did: "Looked at the files", Needs: []Scope{Read},
}, func(c *Call, in listArgs) (Fields, error) {
	if out, ok, err := c.contents(in.Folder, "entries", in.Offset); ok {
		return out, err
	}
	folder, err := c.folder(in.Folder)
	if err != nil {
		return nil, err
	}
	entries, _ := c.Files.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool { return e.Deleted || !Inside(folder, e.Path) })
	list := c.describeAll(entries)
	for i, e := range entries {
		// Without the date, the assistant would read every history to find out what changed.
		if about, ok := list[i].(Fields); ok && e.Kind != vault.KindFolder && !e.EditedAt.IsZero() {
			about["edited"] = e.EditedAt.In(c.Now.Location()).Format("2006-01-02 15:04")
		}
	}
	return page("entries", list, in.Offset, pageSize)
})

func (c *Call) describeAll(entries []vault.Entry) []any {
	list := make([]any, len(entries))
	for i, e := range entries {
		list[i] = c.describe(e)
	}
	return list
}

type searchArgs struct {
	listArgs
	Query    string `json:"query,omitempty" jsonschema:"Words to find, up to 4096 bytes. Required without tag"`
	Tag      string `json:"tag,omitempty" jsonschema:"Tag without #, such as trip or trip/hiking"`
	Semantic bool   `json:"semantic,omitempty" jsonschema:"Include meaning matches"`
}

var search = Define(Tool{
	Name:        "search",
	Description: "Find notes, files and folders with all query words in text or path, any order (exact phrase first, small typos last; fewer words find more). Filter by tag (including nested), or set semantic for meaning matches. Use grep for patterns.",
	Activity:    "Searching notes…", Did: "Searched for", Needs: []Scope{Read},
}, func(c *Call, in searchArgs) (Fields, error) {
	folder, err := c.folder(in.Folder)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(in.Query) == "" && strings.TrimSpace(in.Tag) == "" || len(in.Query) > 4096 {
		return nil, problem("invalid_query", "Give a query of up to 4096 bytes, a tag, or both. Use list to see all files.")
	}
	found := c.Files.Find(c.Context, in.Query, folder, in.Tag)
	var failed error
	if in.Semantic && strings.TrimSpace(in.Query) != "" {
		var sem []vault.Hit
		sem, failed = c.Files.SemanticSearch(c.Context, in.Query, folder)
		if len(sem) > 0 {
			seen := make(map[string]bool, len(found))
			for _, h := range found {
				seen[h.ID] = true
			}
			var tagged map[string]bool
			if tag := strings.TrimPrefix(strings.TrimSpace(in.Tag), "#"); tag != "" {
				tagged = make(map[string]bool)
				for _, t := range c.Files.Tags() {
					if links.HasTag(t.Name, tag) {
						for _, id := range t.Notes {
							tagged[id] = true
						}
					}
				}
			}
			for _, h := range sem {
				if seen[h.ID] {
					continue
				}
				if tagged != nil && !tagged[h.ID] {
					continue
				}
				seen[h.ID] = true
				found = append(found, h)
			}
		}
	}
	out, err := c.hits(found, in.Offset)
	if err == nil && failed != nil {
		out["note"] = "The search for meaning failed, so these are only matches of the words. " + failed.Error()
	}
	return out, err
})

// hits shows each file by the path that it has now.
func (c *Call) hits(found []vault.Hit, offset int) (Fields, error) {
	hits := []any{}
	for _, h := range found {
		e, ok := c.Files.Lookup(h.ID)
		if !ok || e.Deleted {
			continue
		}
		h.Path = e.Path
		// read_asset has no pages for a file that is one long text.
		if document.FormatOf(e.Path) == document.FormatDOCX {
			h.Page = 0
		}
		if !c.Limits.Brief {
			hits = append(hits, h)
			continue
		}
		hit := Fields{"path": h.Path, "kind": e.Kind}
		// A match in the path alone has nothing to quote.
		if h.Excerpt != h.Path {
			hit["excerpt"] = h.Excerpt
			if h.Page > 0 {
				hit["page"] = h.Page
			} else {
				hit["from"] = h.From
			}
		}
		if h.Semantic {
			hit["semantic"] = true
		}
		hits = append(hits, hit)
	}
	size := pageSize
	if c.Limits.Hits > 0 {
		size = c.Limits.Hits
	}
	return page("hits", hits, offset, size)
}

var listTags = Define(Tool{
	Name:        "list_tags",
	Description: "List the tags in use with their number of notes. Reuse them where they fit before you make new ones.",
	Activity:    "Reading tags…", Did: "Looked at the tags", Needs: []Scope{Read},
}, func(c *Call, in listArgs) (Fields, error) {
	folder, err := c.folder(in.Folder)
	if err != nil {
		return nil, err
	}
	var uses []Fields
	for _, tag := range c.Files.Tags() {
		notes := 0
		for _, id := range tag.Notes {
			if e, ok := c.Files.Lookup(id); ok && !e.Deleted && Inside(folder, e.Path) {
				notes++
			}
		}
		if notes > 0 {
			uses = append(uses, Fields{"name": tag.Name, "notes": notes})
		}
	}
	return page("tags", uses, in.Offset, pageSize)
})

type lookupArgs struct {
	Path string `json:"path" jsonschema:"Exact path from the root of the vault, or a copied Folio link containing /n/"`
}

var lookup = Define(Tool{
	Name:        "lookup",
	Description: "Find out what is at an exact path or behind a copied Folio link, without reading it.",
	Activity:    "Looking at the files…", Did: "Looked at", Needs: []Scope{Read},
}, func(c *Call, in lookupArgs) (Fields, error) {
	e, ok := c.entry(in.Path)
	if !ok || e.Deleted {
		return nil, errNotFound
	}
	return Fields{"entry": c.describe(e)}, nil
})

// linked returns the page of a copied link.
func linked(ref string) (string, bool) {
	u, err := url.Parse(ref)
	if err != nil {
		return "", false
	}
	return strings.CutPrefix(u.Path, "/n/")
}

type readArgs struct {
	refArgs
	From     int   `json:"from,omitempty" jsonschema:"Start UTF-16 offset (nextFrom or match)"`
	To       int   `json:"to,omitempty" jsonschema:"End UTF-16 offset (exclusive)"`
	FromLine int   `json:"fromLine,omitempty" jsonschema:"Start line (1-based)"`
	ToLine   int   `json:"toLine,omitempty" jsonschema:"End line (inclusive)"`
	Lines    bool  `json:"lines,omitempty" jsonschema:"Tag lines as line#hash|"`
	Revision int64 `json:"revision,omitempty" jsonschema:"Older version from history"`
}

var read = Define(Tool{
	Name:        "read",
	Description: "Read Markdown of a note, or a slice by from/to (UTF-16) or fromLine/toLine. lines: true tags lines as line#hash| for patch_note. nextFrom continues.",
	Activity:    "Reading a note…", Did: "Read", Needs: []Scope{Read},
}, func(c *Call, in readArgs) (Fields, error) {
	if (in.From != 0 || in.To != 0) && (in.FromLine != 0 || in.ToLine != 0) {
		return nil, problem("invalid_arguments", "Use either from/to or fromLine/toLine, not both.")
	}
	if in.FromLine < 0 || in.ToLine < 0 {
		return nil, problem("invalid_arguments", "fromLine and toLine must be at least 1.")
	}
	if in.FromLine > 0 && in.ToLine > 0 && in.FromLine > in.ToLine {
		return nil, problem("invalid_arguments", "fromLine has to be before or equal to toLine.")
	}
	file, zipped, err := c.unzipped(in.ID)
	if err != nil {
		return nil, err
	}
	var doc vault.Document
	if zipped {
		doc, err = file.note()
	} else {
		doc, err = c.note(in.ID)
	}
	if err != nil {
		return nil, err
	}
	if in.Revision != 0 {
		rows, err := c.Files.History(doc.ID, in.Revision+1, 1)
		if err != nil || len(rows) == 0 || rows[0].Revision != in.Revision || rows[0].Path == "" {
			return nil, problem("not_found", "There is no such version. See history.")
		}
		doc.Text = rows[0].Text
	}

	var (
		text        string
		startUTF    int
		startLine   int
		midLongLine bool
	)
	limit := c.Limits.Read
	if in.FromLine > 0 || in.ToLine > 0 {
		lines := splitDocLines(doc.Text)
		if len(lines) == 0 {
			if in.FromLine > 1 {
				return nil, problem("invalid_offset", "The note is empty.")
			}
			text, startUTF, startLine = "", 0, 1
		} else {
			first := max(1, in.FromLine)
			if first > len(lines) {
				return nil, problem("invalid_offset", fmt.Sprintf("The note has %d lines.", len(lines)))
			}
			last := len(lines)
			if in.ToLine > 0 {
				last = min(in.ToLine, len(lines))
			}
			byteFrom, byteTo := lines[first-1].start, lines[last-1].end
			text = doc.Text[byteFrom:byteTo]
			startUTF = offset.UTF16(doc.Text[:byteFrom])
			startLine = first
		}
	} else {
		end := offset.UTF16(doc.Text)
		if in.To == 0 {
			in.To = end
		} else if in.From > in.To {
			return nil, problem("invalid_offset", "from has to be before to.")
		}
		if in.Lines {
			byteFrom, okFrom := offset.Bytes(doc.Text, in.From)
			byteTo, okTo := offset.Bytes(doc.Text, min(in.To, end))
			if !okFrom || !okTo {
				return nil, problem("invalid_offset", fmt.Sprintf("The note has the offsets 0 to %d. Use those that other tools return.", end))
			}
			// Align to complete lines so every returned line matches its document hash,
			// unless the caller is continuing mid-way through a line longer than limit.
			if byteFrom > 0 && doc.Text[byteFrom-1] != '\n' {
				lineStart := strings.LastIndexByte(doc.Text[:byteFrom], '\n') + 1
				lineEnd := len(doc.Text)
				if nl := strings.IndexByte(doc.Text[byteFrom:], '\n'); nl >= 0 {
					lineEnd = byteFrom + nl + 1
				}
				if limit > 0 && lineEnd-lineStart > limit {
					midLongLine = true
					byteTo = min(byteTo, lineEnd)
				} else {
					byteFrom = lineStart
				}
			}
			if !midLongLine && byteTo > byteFrom && byteTo < len(doc.Text) && doc.Text[byteTo-1] != '\n' {
				if nl := strings.IndexByte(doc.Text[byteTo:], '\n'); nl >= 0 {
					byteTo += nl + 1
				} else {
					byteTo = len(doc.Text)
				}
			}
			text = doc.Text[byteFrom:byteTo]
			startUTF = offset.UTF16(doc.Text[:byteFrom])
			startLine = 1 + strings.Count(doc.Text[:byteFrom], "\n")
		} else {
			text, err = merge.Slice(doc.Text, in.From, min(in.To, end))
			if err != nil {
				return nil, problem("invalid_offset", fmt.Sprintf("The note has the offsets 0 to %d. Use those that other tools return.", end))
			}
			startUTF = in.From
		}
	}

	out := Fields{"entry": c.describe(doc.Entry)}
	if in.Lines {
		if midLongLine {
			part := text
			if limit > 0 && len(part) > limit {
				part = offset.Left(part, limit)
			}
			out["text"] = part
			if len(part) < len(text) || startUTF+offset.UTF16(part) < offset.UTF16(doc.Text) {
				out["nextFrom"] = startUTF + offset.UTF16(part)
			}
			out["note"] = fmt.Sprintf("Line %d is longer than one read, so line anchors were omitted. Edit this line with expectedText.", startLine)
			return out, nil
		}
		formatted, rawLen, linesShown, cut, lineClipped := formatAnchoredBounded(text, splitDocLines(doc.Text), startLine, limit)
		out["text"] = formatted
		if cut {
			nextFrom := startUTF + offset.UTF16(text[:rawLen])
			out["nextFrom"] = nextFrom
			if lineClipped {
				out["note"] = fmt.Sprintf("Line %d is longer than one read, so line anchors were omitted. Continue with from: %d (without lines: true) and edit it with expectedText.", startLine, nextFrom)
			} else {
				out["nextLine"] = startLine + linesShown
			}
		}
		return out, nil
	}
	out["text"] = text
	if limit > 0 && len(text) > limit {
		part := offset.Left(text, limit)
		out["text"], out["nextFrom"] = part, startUTF+offset.UTF16(part)
	}
	return out, nil
})

// formatAnchoredBounded formats lines with "<line>#<hash>|" prefixes without
// splitting lines, stopping once the formatted size would exceed limit (if > 0).
// When a single line exceeds limit, anchors are omitted so callers cannot use a
// full-line hash to replace a line whose tail they have not seen.
func formatAnchoredBounded(text string, lines []docLine, startLine, limit int) (formatted string, rawBytes, linesShown int, truncated, lineClipped bool) {
	if text == "" {
		return "", 0, 0, false, false
	}
	if limit <= 0 {
		return tagLines(text, lines[startLine-1:], startLine), len(text), strings.Count(text, "\n") + 1, false, false
	}
	var b strings.Builder
	lineNum := startLine
	for raw := range strings.Lines(text) {
		prefix := fmt.Sprintf("%d#%s|", lineNum, lines[lineNum-1].hash)
		if b.Len() > 0 && b.Len()+len(prefix)+len(raw) > limit {
			return b.String(), rawBytes, linesShown, true, false
		}
		if b.Len() == 0 && len(raw) > limit {
			part := offset.Left(raw, limit)
			return part, len(part), 0, true, true
		}
		b.WriteString(prefix)
		b.WriteString(raw)
		rawBytes += len(raw)
		linesShown++
		lineNum++
	}
	return b.String(), rawBytes, linesShown, false, false
}

var outline = Define(Tool{
	Name:        "outline",
	Description: "List headings (level, line range, offset) and collapsible blocks, with collapsed state.",
	Activity:    "Reading a note…", Did: "Read", Needs: []Scope{Read},
}, func(c *Call, in refPageArgs) (Fields, error) {
	doc, err := c.note(in.ID)
	if err != nil {
		return nil, err
	}
	folds, err := c.Files.Folds(doc.ID)
	if err != nil {
		return nil, err
	}
	var headings []Fields
	at := map[int]Fields{}
	for _, h := range docHeadings(doc.Text) {
		heading := Fields{"level": h.level, "text": h.text, "from": h.fromUTF16, "line": h.line, "endLine": h.endLine}
		headings, at[h.fromUTF16] = append(headings, heading), heading
	}
	for _, s := range links.Sections(doc.Text) {
		one := at[s.From]
		if s.Level == 0 {
			byteAt, _ := offset.Bytes(doc.Text, s.From)
			one = Fields{"block": true, "text": s.Title, "from": s.From, "line": 1 + strings.Count(doc.Text[:byteAt], "\n")}
			headings = append(headings, one)
		}
		if one != nil && s.Open == folds[s.Key] {
			one["collapsed"] = true
		}
	}
	slices.SortStableFunc(headings, func(a, b Fields) int { return a["from"].(int) - b["from"].(int) })
	out, err := page("headings", headings, in.Offset, pageSize)
	if err == nil && !c.Limits.Brief {
		out["revision"] = doc.Revision
	}
	return out, err
})

var backlinks = Define(Tool{
	Name:        "backlinks",
	Description: "Find the notes that link to a note or attachment.",
	Activity:    "Following links…", Did: "Followed the links to", Needs: []Scope{Read},
}, func(c *Call, in refPageArgs) (Fields, error) {
	e, err := c.file(in.ID)
	if err != nil {
		return nil, err
	}
	return c.hits(c.Files.Links(e.ID).Inbound, in.Offset)
})

var outboundLinks = Define(Tool{
	Name:        "outbound_links",
	Description: "Find the files that a note links to or shows.",
	Activity:    "Following links…", Did: "Followed the links in", Needs: []Scope{Read},
}, func(c *Call, in refPageArgs) (Fields, error) {
	doc, err := c.note(in.ID)
	if err != nil {
		return nil, err
	}
	return c.hits(c.Files.Links(doc.ID).Outbound, in.Offset)
})

type historyArgs struct {
	refArgs
	Before int64 `json:"before,omitempty" jsonschema:"Only versions before this revision, such as nextBefore"`
	Limit  int   `json:"limit,omitempty" jsonschema:"Number of versions, 1 to 100"`
}

type version struct {
	vault.Revision
	Cut bool `json:"textOmitted,omitempty"`
}

var history = Define(Tool{
	Name:        "history",
	Description: "List the versions of a file, newest first, with the text of notes and text files. Read others with read or read_asset, and restore one with restore_version.",
	Activity:    "Reading the history…", Did: "Looked at the versions of", Needs: []Scope{Read},
}, func(c *Call, in historyArgs) (Fields, error) {
	e, ok := c.entry(in.ID)
	if !ok {
		return nil, errNotFound
	}
	if in.Before < 0 || in.Limit < 0 || in.Limit > 100 {
		return nil, problem("invalid_arguments", "Use a limit of 1 to 100, and pass nextBefore unchanged.")
	}
	rows, err := c.Files.History(e.ID, in.Before, in.Limit)
	if err != nil {
		return nil, errNotFound
	}
	out := Fields{"entry": c.describe(e)}
	if n := len(rows); n > 0 && rows[n-1].Revision > 1 {
		out["nextBefore"] = rows[n-1].Revision
	}
	versions, left := []version{}, c.Limits.Text
	for _, row := range rows {
		if row.Path == "" {
			continue // it was outside the folder of the caller
		}
		v := version{Revision: row}
		size := len(row.Text)
		if row.Alternative != nil {
			size += len(*row.Alternative)
		}
		if c.Limits.Text > 0 && size > left {
			v.Text, v.Alternative, v.Cut = "", nil, true
		} else {
			left -= size
		}
		versions = append(versions, v)
	}
	out["versions"] = versions
	return out, nil
})

var listTrash = Define(Tool{
	Name:        "list_trash",
	Description: "List deleted files and folders that restore can bring back.",
	Activity:    "Looking at the trash…", Did: "Looked at the trash", Needs: []Scope{Read},
}, func(c *Call, in listArgs) (Fields, error) {
	folder, err := c.below(in.Folder)
	if err != nil {
		return nil, err
	}
	entries, cursor := c.Files.Tree()
	entries = slices.DeleteFunc(entries, func(e vault.Entry) bool { return !e.Deleted || !Inside(folder, e.Path) })
	out, err := page("entries", c.describeAll(entries), in.Offset, pageSize)
	if err == nil && folder == "" && !c.Limits.Brief {
		out["cursor"] = cursor
	}
	return out, err
})
