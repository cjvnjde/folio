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
	opening     = regexp.MustCompile("^---[ \t]*(?:\r\n|\n|\r)")
	closing     = regexp.MustCompile(`(?m)^(?:---|\.\.\.)[ \t]*\r?$`)
	yamlStart   = regexp.MustCompile(`^[ \t]*(?:#|(?:[\w.-]+|".+?"|'.+?')[ \t]*:)`)
	valueStart  = regexp.MustCompile(`:[ \t]*$`)
	valueEnd    = regexp.MustCompile(`^[ \t]*(?:\r?\n|$)`)
	plainValue  = regexp.MustCompile(`^\p{L}[\p{L}\p{N} _-]*$`)
	emptyLines  = regexp.MustCompile("^(?:[ \t]*(?:\r\n?|\n))+")
	untitled    = regexp.MustCompile(`^Untitled(?: \(\d+\))?$`)
	icon        = regexp.MustCompile(`^(?:[\p{So}\x{203C}\x{2049}\x{2194}-\x{21AA}]|[0-9#*]\x{FE0F}?\x{20E3})[\p{So}\p{M}\x{200D}\x{1F3FB}-\x{1F3FF}]* +`)
)

// Is tells whether a note is a template.
func Is(name string) bool {
	return len(name) > len(folder) && strings.EqualFold(name[:len(folder)+1], folder+"/")
}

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

// List returns the templates that are visible to the caller, by path.
func List(notes Notes, visible func(string) bool) []Template {
	var out []Template
	tree, _ := notes.Tree()
	for _, e := range tree {
		if e.Kind != vault.KindNote || e.Deleted || !Is(e.Path) || !visible(e.Path) {
			continue
		}
		doc, err := notes.Read(e.ID)
		if err != nil || doc.Entry != e {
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
// their folder, or of the closest folder around it.
func For(list []Template, name string) (Template, bool) {
	best, depth := Template{}, -1
	if Is(name) {
		return best, false
	}
	parent := strings.ToLower(path.Dir(name)) + "/"
	for _, t := range list {
		for _, f := range t.Folders {
			f = strings.Trim(strings.ToLower(f), "/")
			if (f == "" || strings.HasPrefix(parent, f+"/")) && len(f) > depth {
				best, depth = t, len(f)
			}
		}
	}
	return best, depth >= 0
}

// Text is what a note at a path gets from a template, with everything filled
// in that is known. A template made from another one keeps all of its blanks.
func (t Template) Text(notes Notes, name string, now time.Time) string {
	text := notes.Relocate(t.text, t.Path, name)
	if Is(name) {
		return text
	}
	return fill(text, title(name), now)
}

// The page title in a filename, empty while the page has none.
func title(name string) string {
	name = strings.TrimSuffix(path.Base(name), path.Ext(name))
	name = strings.TrimSpace(icon.ReplaceAllString(name, ""))
	if untitled.MatchString(name) {
		return ""
	}
	return name
}

// Where the header ends, after its closing line but before the line break.
func bodyStart(text string) int {
	start := len(opening.FindString(text))
	if start == 0 {
		return 0
	}
	end := closing.FindStringIndex(text[start:])
	if end == nil || end[0] > 65536 || !yamlStart.MatchString(text[start:start+end[0]]) {
		return 0
	}
	return start + len(strings.TrimSuffix(text[start:start+end[1]], "\r"))
}

func fill(text, title string, now time.Time) string {
	text = strings.TrimPrefix(text, "\uFEFF")
	start := bodyStart(text)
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
	switch header[from-1] {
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

// The properties of a header as pairs of keys and values.
func fields(header string) []*yaml.Node {
	var doc yaml.Node
	if yaml.Load([]byte(headerBlank.ReplaceAllString(header, "")), &doc, yaml.WithSingleDocument()) != nil ||
		len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		return nil
	}
	return doc.Content[0].Content
}

func folderField(header string) (key, value *yaml.Node) {
	pairs := fields(header)
	for i := 0; i+1 < len(pairs); i += 2 {
		if pairs[i].Value == "folder" {
			return pairs[i], pairs[i+1]
		}
	}
	return nil, nil
}

func folders(text string) []string {
	text = strings.TrimPrefix(text, "\uFEFF")
	_, value := folderField(text[:bodyStart(text)])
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

// The lines of the folder property.
func folderLines(header string) (from, to int, ok bool) {
	key, value := folderField(header)
	if key == nil {
		return 0, 0, false
	}
	last := max(key.Line, value.Line)
	for _, item := range value.Content {
		last = max(last, item.Line)
	}
	line := 1
	for i := 0; i < len(header); i++ {
		if line == key.Line && from == 0 {
			from = i
		}
		if header[i] == '\n' {
			if line++; line > last {
				return from, i + 1, true
			}
		}
	}
	return 0, 0, false
}
