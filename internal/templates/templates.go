// Package templates reads the notes that other notes start from. It follows
// the same rules as web/src/vault/templates.ts.
package templates

import (
	"encoding/json/jsontext"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"folio/internal/links"
	"folio/internal/vault"
	"go.yaml.in/yaml/v4"
)

const folder = "Templates"

// Template is a note in the Templates folder at the root of the vault. New
// notes in its Folders start from it; "/" stands for the whole vault.
type Template struct {
	ID      string   `json:"id"`
	Path    string   `json:"path"`
	Folders []string `json:"folders,omitempty"`
	Blanks  []string `json:"blanks,omitempty"`
	text    string
}

type Notes interface {
	Tree() ([]vault.Entry, int64)
	Read(string) (vault.Document, error)
	Relocate(text, from, to string) string
}

var (
	blank     = regexp.MustCompile(`\{\{[ \t]*([^{}\s](?:[^{}\r\n]*[^{}\s])?)[ \t]*\}\}`)
	automatic = regexp.MustCompile(`(?i)\{\{[ \t]*(date|time|title)[ \t]*(?::[ \t]*([^{}\r\n]*[^{}\s])[ \t]*)?\}\}`)
	// A blank in a property leaves an empty value.
	headerBlank = regexp.MustCompile(`[ \t]*(?:"\{\{[^{}\r\n]+\}\}"|'\{\{[^{}\r\n]+\}\}'|\{\{[^{}\r\n]+\}\})`)
	valueStart  = regexp.MustCompile(`:[ \t]*$`)
	valueEnd    = regexp.MustCompile(`^[ \t]*(?:\r?\n|$)`)
	plainValue  = regexp.MustCompile(`^\p{L}[\p{L}\p{N} _-]*$`)
	emptyLines  = regexp.MustCompile("^(?:[ \t]*(?:\r\n?|\n))+")
	untitled    = regexp.MustCompile(`^Untitled(?: \(\d+\))?$`)
	// What stays in a header after the folder property: an empty line or a comment.
	kept = regexp.MustCompile(`^[ \t\r]*(?:#.*)?\n?$`)
)

// Is tells whether a note is a template.
func Is(name string) bool { return in(folder, name) }

func in(folder, name string) bool {
	return len(name) > len(folder) && strings.EqualFold(name[:len(folder)+1], folder+"/")
}

// The blanks and dates in these notes are their own text. They are filled in
// where the note is used.
func keepsBlanks(name string) bool { return Is(name) || in(promptFolder, name) }

// Folder is where templates are, also before there is one.
func Folder(notes Notes) string {
	tree, _ := notes.Tree()
	for _, e := range tree {
		if e.Kind == vault.KindFolder && !e.Deleted && strings.EqualFold(e.Path, folder) {
			return e.Path
		}
	}
	return folder
}

// documents are the notes in a folder, by path.
func documents(notes Notes, folder string) []vault.Document {
	var out []vault.Document
	tree, _ := notes.Tree()
	for _, e := range tree {
		if e.Kind != vault.KindNote || e.Deleted || !in(folder, e.Path) {
			continue
		}
		if doc, err := notes.Read(e.ID); err == nil && doc.Entry == e {
			out = append(out, doc)
		}
	}
	return out
}

// List returns the templates that are visible to the caller, by path.
func List(notes Notes, visible func(string) bool) []Template {
	var out []Template
	for _, doc := range documents(notes, folder) {
		e := doc.Entry
		if !visible(e.Path) {
			continue
		}
		t := Template{ID: e.ID, Path: e.Path, Folders: folders(doc.Text), text: doc.Text}
		for _, match := range blank.FindAllStringSubmatch(doc.Text, -1) {
			if !automatic.MatchString(match[0]) && !slices.Contains(t.Blanks, match[1]) {
				t.Blanks = append(t.Blanks, match[1])
			}
		}
		out = append(out, t)
	}
	return out
}

// For picks the template that new notes at a path start from: the one of
// their folder, or of the closest folder around it. A project note is about the folder
// and not one more note of its kind, so it starts empty.
func For(list []Template, name string) (Template, bool) {
	best, depth := Template{}, -1
	if keepsBlanks(name) || IsProject(name) {
		return best, false
	}
	parent := links.Fold(path.Dir(name)) + "/"
	for _, t := range list {
		for _, f := range t.Folders {
			f = strings.Trim(links.Fold(f), "/")
			if (f == "" || strings.HasPrefix(parent, f+"/")) && len(f) > depth {
				best, depth = t, len(f)
			}
		}
	}
	return best, depth >= 0
}

// Text is what a note at a path gets from a template, with everything filled
// in that is known. A template or a prompt made from one keeps all of its blanks.
func (t Template) Text(notes Notes, name string, now time.Time) string {
	text := notes.Relocate(t.text, t.Path, name)
	if keepsBlanks(name) {
		return text
	}
	return fill(text, title(name), now)
}

// The page title in a filename, empty while the page has none.
func title(name string) string {
	name = strings.TrimSuffix(path.Base(name), path.Ext(name))
	_, name = vault.SplitTitle(name)
	name = strings.TrimSpace(name)
	if untitled.MatchString(name) {
		return ""
	}
	return name
}

func fill(text, title string, now time.Time) string {
	text = strings.TrimPrefix(text, "\uFEFF")
	start := links.Frontmatter(text)
	header, body := "", fillWords(text[start:], title, now, nil)
	if start > 0 {
		header = headerBlank.ReplaceAllString(fillWords(text[:start], title, now, quote), "")
		if from, to, ok := folderLines(header); ok {
			header = header[:from] + header[to:]
		}
		if len(fields(header)) == 0 {
			header, body = "", emptyLines.ReplaceAllString(body, "")
		}
	}
	return header + body
}

func fillWords(text, title string, now time.Time, write func(text, title string, from, to int) string) string {
	var out strings.Builder
	last := 0
	for _, m := range automatic.FindAllStringSubmatchIndex(text, -1) {
		out.WriteString(text[last:m[0]])
		last = m[1]
		layout := ""
		if m[4] >= 0 {
			layout = text[m[4]:m[5]]
		}
		switch kind := strings.ToLower(text[m[2]:m[3]]); {
		case kind == "title" && title == "":
			out.WriteString(text[m[0]:m[1]])
		case kind == "title" && write != nil:
			out.WriteString(write(text, title, m[0], m[1]))
		case kind == "title":
			out.WriteString(title)
		case layout != "":
			out.WriteString(format(now, layout))
		case kind == "date":
			out.WriteString(now.Format("2006-01-02"))
		default:
			out.WriteString(now.Format("15:04"))
		}
	}
	return out.String() + text[last:]
}

// A title in a property must stay valid YAML.
func quote(header, title string, from, to int) string {
	encoded, _ := jsontext.AppendQuote(nil, title)
	switch enclosingQuote(header, from) {
	case '"':
		return string(encoded[1 : len(encoded)-1])
	case '\'':
		return strings.ReplaceAll(title, "'", "''")
	}
	if valueStart.MatchString(header[:from]) && valueEnd.MatchString(header[to:]) && !plainValue.MatchString(title) {
		return string(encoded)
	}
	return title
}

// enclosingQuote reports the double or single quote byte when position from
// sits inside a quoted YAML value on its line, or 0 otherwise.
func enclosingQuote(header string, from int) byte {
	lineStart := strings.LastIndexByte(header[:from], '\n') + 1
	colon := strings.IndexByte(header[lineStart:from], ':')
	if colon < 0 {
		return 0
	}
	val := strings.TrimLeft(header[lineStart+colon+1:from], " \t")
	if val == "" || (val[0] != '"' && val[0] != '\'') {
		return 0
	}
	q := val[0]
	for i := 1; i < len(val); i++ {
		if q == '"' && val[i] == '\\' {
			i++
			continue
		}
		if val[i] == q {
			if q == '\'' && i+1 < len(val) && val[i+1] == '\'' {
				i++
				continue
			}
			return 0
		}
	}
	return q
}

// The properties of a header as pairs of keys and values.
func fields(header string) []*yaml.Node {
	return pairs(headerBlank.ReplaceAllString(header, ""))
}

func pairs(header string) []*yaml.Node {
	var doc yaml.Node
	if yaml.Load([]byte(header), &doc, yaml.WithSingleDocument()) != nil ||
		len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		return nil
	}
	return doc.Content[0].Content
}

// The folder property and the key of the one after it.
func folderField(header string) (key, value, next *yaml.Node) {
	pairs := fields(header)
	for i := 0; i+1 < len(pairs); i += 2 {
		if pairs[i].Value == "folder" {
			if i+2 < len(pairs) {
				next = pairs[i+2]
			}
			return pairs[i], pairs[i+1], next
		}
	}
	return nil, nil, nil
}

func folders(text string) []string {
	text = strings.TrimPrefix(text, "\uFEFF")
	_, value, _ := folderField(text[:links.Frontmatter(text)])
	if value == nil {
		return nil
	}
	items := []*yaml.Node{value}
	if value.Kind == yaml.SequenceNode {
		items = value.Content
	}
	var out []string
	for _, item := range items {
		if name := strings.TrimSpace(item.Value); item.Kind == yaml.ScalarNode && item.Tag != "!!null" && name != "" {
			if name = strings.Trim(name, "/"); name == "" {
				name = "/"
			}
			out = append(out, name)
		}
	}
	return out
}

// The lines of the folder property, up to the next one. Comments between the
// two stay.
func folderLines(header string) (from, to int, ok bool) {
	key, value, next := folderField(header)
	if key == nil {
		return 0, 0, false
	}
	last := max(key.Line, value.Line)
	for _, item := range value.Content {
		last = max(last, item.Line)
	}
	lines := strings.SplitAfter(header, "\n")
	end := len(lines) - 1 // the closing line
	if next != nil {
		end = next.Line - 1
	}
	for end > last && kept.MatchString(lines[end-1]) {
		end--
	}
	if end < last {
		return 0, 0, false
	}
	from = len(strings.Join(lines[:key.Line-1], ""))
	return from, from + len(strings.Join(lines[key.Line-1:end], "")), true
}
