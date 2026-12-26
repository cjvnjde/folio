package links

import (
	"net/url"
	"path"
	"path/filepath"
	"strings"
)

// Markdown uses the same relative, URL-encoded destinations as the editor.
// A filename is data even when it contains Markdown punctuation.
func Markdown(from, to string) string {
	name := path.Base(to)
	if strings.EqualFold(path.Ext(name), ".md") {
		name = name[:len(name)-3]
	}
	var label strings.Builder
	for _, r := range name {
		if strings.ContainsRune("\\[]*_`~<>|&", r) {
			label.WriteByte('\\')
		}
		label.WriteRune(r)
	}
	return Named(label.String(), from, to)
}

// Named is such a link with a label of its own, in Markdown.
func Named(label, from, to string) string {
	return "[" + label + "](" + address(from, to) + ")"
}

func address(from, to string) string {
	rel, err := filepath.Rel(filepath.FromSlash(path.Dir(from)), filepath.FromSlash(to))
	if err != nil {
		rel = "/" + to
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	for i, part := range parts {
		parts[i] = strings.ReplaceAll(url.QueryEscape(part), "+", "%20")
	}
	return strings.Join(parts, "/")
}
