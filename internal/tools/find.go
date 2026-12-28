package tools

import (
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"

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
	Query string `json:"query,omitempty" jsonschema:"Words to find, at most 4096 bytes. Required without a tag"`
	Tag   string `json:"tag,omitempty" jsonschema:"Tag without #, such as trip or trip/hiking"`
}

var search = Define(Tool{
	Name:        "search",
	Description: "Find the notes, files and folders with all words of the query in their text or path, in any order. Those with the exact phrase come first, those with small typos last. Fewer words find more. Set tag to keep only notes with that tag or one nested in it, also without a query. Search inside one note with search_note.",
	Activity:    "Searching notes…", Did: "Searched for", Needs: []Scope{Read},
}, func(c *Call, in searchArgs) (Fields, error) {
	folder, err := c.folder(in.Folder)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(in.Query) == "" && strings.TrimSpace(in.Tag) == "" || len(in.Query) > 4096 {
		return nil, problem("invalid_query", "Give a query of up to 4096 bytes, a tag, or both. Use list to see all files.")
	}
	return c.hits(c.Files.Find(c.Context, in.Query, folder, in.Tag), in.Offset)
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
		if !c.Limits.Brief {
			hits = append(hits, h)
			continue
		}
		hit := Fields{"path": h.Path, "kind": e.Kind}
		// A match in the path alone has nothing to quote.
		if h.Excerpt != h.Path {
			hit["excerpt"], hit["from"] = h.Excerpt, h.From
		}
		hits = append(hits, hit)
	}
	size := pageSize
	if c.Limits.Hits > 0 {
		size = c.Limits.Hits
	}
	return page("hits", hits, offset, size)
}

type searchNoteArgs struct {
	refArgs
	Query string `json:"query" jsonschema:"Text to find, at most 256 bytes. Case matters"`
	Regex bool   `json:"regex,omitempty" jsonschema:"The query is an RE2 pattern for single lines. (?i) ignores case"`
	From  int    `json:"from,omitempty" jsonschema:"Start in the line at this offset, such as nextFrom"`
	Limit int    `json:"limit,omitempty" jsonschema:"Number of matches, 1 to 50, by default 20"`
}

// finder tells where a line has a text or pattern, or gives a negative number. Accents
// in another form count too, if the line doesn't have it as it is written.
func finder(query string, regex bool) (func(line string) int, error) {
	in := func(query string) (func(string) int, error) {
		if !regex {
			return func(line string) int { return strings.Index(line, query) }, nil
		}
		re, err := regexp.Compile(query)
		return func(line string) int {
			if at := re.FindStringIndex(line); at != nil {
				return at[0]
			}
			return -1
		}, err
	}
	exact, err := in(query)
	if err != nil {
		return nil, err
	}
	alike, err := in(links.Form(query))
	if err != nil {
		return exact, nil // a range of characters can end before it starts then
	}
	return func(line string) int {
		if at := exact(line); at >= 0 {
			return at
		}
		at := alike(links.Form(line))
		if at >= 0 {
			at, _ = links.Written(line, at, at)
		}
		return at
	}, nil
}

type lineMatch struct {
	Line    int    `json:"line"`
	From    int    `json:"from"`
	Snippet string `json:"snippet"`
}

var searchNote = Define(Tool{
	Name:        "search_note",
	Description: "Find lines in one note. Returns the line number, the offset from of the first match in the line and the text around it. Use it to find your way in a long note, then read from there.",
	Activity:    "Searching a note…", Did: "Searched for", Needs: []Scope{Read},
}, func(c *Call, in searchNoteArgs) (Fields, error) {
	if in.Limit == 0 {
		in.Limit = 20
	}
	if in.Query == "" || len(in.Query) > 256 || in.Limit < 1 || in.Limit > 50 {
		return nil, problem("invalid_query", "Use a query of 1 to 256 bytes and a limit of 1 to 50.")
	}
	find, err := finder(in.Query, in.Regex)
	if err != nil {
		return nil, problem("invalid_query", "Use RE2 syntax, which has no lookaround or backreferences. "+err.Error())
	}
	doc, err := c.note(in.ID)
	if err != nil {
		return nil, err
	}
	matches := []lineMatch{}
	out := Fields{}
	line, start := 0, 0
	for raw := range strings.Lines(doc.Text) {
		line++
		from := start
		start += offset.UTF16(raw)
		if start <= in.From {
			continue
		}
		body, ended := strings.CutSuffix(raw, "\n")
		if ended {
			body = strings.TrimSuffix(body, "\r")
		}
		at := find(body)
		if at < 0 {
			continue
		}
		if len(matches) == in.Limit {
			out["nextFrom"] = from
			break
		}
		snippet := at - len(offset.Right(body[:at], 96))
		matches = append(matches, lineMatch{line, from + offset.UTF16(body[:at]), offset.Left(body[snippet:], 352)})
	}
	out["matches"] = matches
	return out, nil
})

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
	From     int   `json:"from,omitempty" jsonschema:"Offset to start at, such as nextFrom, or from of a heading or match"`
	To       int   `json:"to,omitempty" jsonschema:"Offset to stop before, such as from of the next heading"`
	Revision int64 `json:"revision,omitempty" jsonschema:"Older version from history"`
}

var read = Define(Tool{
	Name:        "read",
	Description: "Read the exact Markdown of a note, or a part of it. If nextFrom is in the answer, the text goes on there. All offsets in Folio count UTF-16 code units.",
	Activity:    "Reading a note…", Did: "Read", Needs: []Scope{Read},
}, func(c *Call, in readArgs) (Fields, error) {
	doc, err := c.note(in.ID)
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
	end := offset.UTF16(doc.Text)
	if in.To == 0 {
		in.To = end
	} else if in.From > in.To {
		return nil, problem("invalid_offset", "from has to be before to.")
	}
	text, err := merge.Slice(doc.Text, in.From, min(in.To, end))
	if err != nil {
		return nil, problem("invalid_offset", fmt.Sprintf("The note has the offsets 0 to %d. Use those that other tools return.", end))
	}
	out := Fields{"entry": c.describe(doc.Entry), "text": text}
	if limit := c.Limits.Text; limit > 0 && len(text) > limit {
		part := offset.Left(text, limit)
		out["text"], out["nextFrom"] = part, in.From+offset.UTF16(part)
	}
	return out, nil
})

var outline = Define(Tool{
	Name:        "outline",
	Description: "List the headings of a note with their level and offset, to read or comment on single sections. Collapsible blocks are in the list too, and collapsed tells which of them are.",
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
	for _, h := range links.Headings(doc.Text) {
		heading := Fields{"level": h.Level, "text": h.Text, "from": h.From}
		headings, at[h.From] = append(headings, heading), heading
	}
	for _, s := range links.Sections(doc.Text) {
		one := at[s.From]
		if s.Level == 0 {
			one = Fields{"block": true, "text": s.Title, "from": s.From}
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
