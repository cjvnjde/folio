// Package templates reads the notes that other notes start from. It follows
// the same rules as web/src/vault/templates.ts.
package templates

import (
	"encoding/json/jsontext"
	"iter"
	"path"
	"regexp"
	"slices"
	"strconv"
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
	plainValue  = regexp.MustCompile(`^\p{L}[\p{L}\p{N} _-]*$`)
	// What ends text without quotes in YAML, or makes something else of it. In a list
	// with brackets, a few more characters do.
	needsQuotes     = regexp.MustCompile("^[\\s,\\[\\]{}#&*!|>'\"%@`]|^[-?:](?:\\s|$)|:(?:\\s|$)|\\s#|\\s$|[\\x00-\\x1f\\x7f]")
	needsFlowQuotes = regexp.MustCompile(`[,\[\]{}]`)
	// Where a value goes in the header, while YAML tells what is around it.
	mark       = regexp.MustCompile("\uE000(\\d+)\uE001")
	emptyLines = regexp.MustCompile("^(?:[ \t]*(?:\r\n?|\n))+")
	untitled   = regexp.MustCompile(`^Untitled(?: \(\d+\))?$`)
	// What stays in a header after the folder property: an empty line or a comment.
	kept = regexp.MustCompile(`^[ \t\r]*(?:#.*)?\n?$`)
)

// Is tells whether a note is a template.
func Is(name string) bool { return in(folder, name) }

func in(folder, name string) bool {
	return len(name) > len(folder) && strings.EqualFold(name[:len(folder)+1], folder+"/")
}

// Followed tells whether an assistant follows what a file says like the words of the owner,
// only because of its place: a project note, a skill with its files, or an automation.
func Followed(name string) bool {
	return IsProject(name) || HoldsSkills(name) || HoldsAutomations(name)
}

// The blanks and dates in these notes are their own text. They are filled in
// where the note is used.
func keepsBlanks(name string) bool { return Is(name) || IsSkill(name) || IsAutomation(name) }

// Folder is where templates are, also before there is one.
func Folder(notes Notes) string { return rootFolder(notes, folder) }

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
		header = fillHeader(text[:start], title, now)
		if pairs(header) == nil {
			// The other properties are worth more than the title.
			header = fillHeader(text[:start], "", now)
		}
		if from, to, ok := folderLines(header); ok {
			header = header[:from] + header[to:]
		}
		if len(pairs(header)) == 0 {
			header, body = "", emptyLines.ReplaceAllString(body, "")
		}
	}
	return header + body
}

// fillHeader fills in the properties of a template, and leaves the other blanks
// empty. A title can have any characters, so what is around a blank decides how its
// value is written.
func fillHeader(header, title string, now time.Time) string {
	type value struct {
		text, written string
		title         bool
	}
	var values []*value
	header = fillWords(header, title, now, func(kind, text string) string {
		values = append(values, &value{text: text, written: text, title: kind == "title"})
		return "\uE000" + strconv.Itoa(len(values)-1) + "\uE001"
	})
	header = headerBlank.ReplaceAllString(header, "")
	put := func(text string, write func(*value) string) string {
		return mark.ReplaceAllStringFunc(text, func(m string) string {
			if i, err := strconv.Atoi(mark.FindStringSubmatch(m)[1]); err == nil && i < len(values) {
				return write(values[i])
			}
			return m
		})
	}
	for text, in := range scalars(pairs(header), false) {
		put(text.Value, func(v *value) string {
			switch encoded := quoted(v.text); {
			case text.Style&yaml.DoubleQuotedStyle != 0:
				v.written = encoded[1 : len(encoded)-1]
			case text.Style&yaml.SingleQuotedStyle != 0:
				v.written = strings.ReplaceAll(v.text, "'", "''")
			}
			return ""
		})
		if text.Style&^(yaml.TaggedStyle|yaml.FlowStyle) != 0 {
			continue
		}
		// A title that is the whole value stays text, also if it is a number or a date.
		only := false
		filled := put(text.Value, func(v *value) string {
			only = v.title && mark.FindString(text.Value) == text.Value
			return v.text
		})
		if filled != text.Value && (only && !plainValue.MatchString(filled) ||
			needsQuotes.MatchString(filled) || in && needsFlowQuotes.MatchString(filled)) {
			header = strings.Replace(header, text.Value, quoted(filled), 1)
		}
	}
	return put(header, func(v *value) string { return v.written })
}

func quoted(text string) string {
	encoded, _ := jsontext.AppendQuote(nil, text)
	return string(encoded)
}

// scalars are the texts in a header, each with whether it is between brackets.
func scalars(nodes []*yaml.Node, flow bool) iter.Seq2[*yaml.Node, bool] {
	return func(yield func(*yaml.Node, bool) bool) {
		for _, n := range nodes {
			if n.Kind == yaml.ScalarNode && !yield(n, flow) {
				return
			}
			for text, in := range scalars(n.Content, flow || n.Style&yaml.FlowStyle != 0) {
				if !yield(text, in) {
					return
				}
			}
		}
	}
}

func fillWords(text, title string, now time.Time, write func(kind, value string) string) string {
	if write == nil {
		write = func(_, value string) string { return value }
	}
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
		case kind == "title":
			out.WriteString(write(kind, title))
		case layout != "":
			out.WriteString(write(kind, format(now, layout)))
		case kind == "date":
			out.WriteString(write(kind, now.Format("2006-01-02")))
		default:
			out.WriteString(write(kind, now.Format("15:04")))
		}
	}
	return out.String() + text[last:]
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
func folderField(pairs []*yaml.Node) (key, value, next *yaml.Node) {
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
	_, value, _ := folderField(fields(text[:links.Frontmatter(text)]))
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
	key, value, next := folderField(pairs(header))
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
