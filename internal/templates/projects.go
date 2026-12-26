package templates

import (
	"cmp"
	"path"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/vault"
)

const projectNote = "Project"

// IsProject tells whether a note makes its folder a project, by its name alone.
// web/src/vault/projects.ts has the same rule.
func IsProject(name string) bool {
	return !keepsBlanks(name) && strings.EqualFold(title(name), projectNote)
}

// Projects are the project notes that hold for a file or folder: the one in the folder
// and those in all folders around it. The widest project comes first.
func Projects(entries []vault.Entry, name string) []vault.Entry {
	inside := links.Form(name) + "/"
	out := slices.DeleteFunc(slices.Clone(entries), func(e vault.Entry) bool {
		if e.Kind != vault.KindNote || e.Deleted || !IsProject(e.Path) {
			return true
		}
		folder := path.Dir(e.Path)
		return folder != "." && !strings.HasPrefix(inside, links.Form(folder)+"/")
	})
	depth := func(e vault.Entry) int { return strings.Count(e.Path, "/") }
	slices.SortStableFunc(out, func(a, b vault.Entry) int { return cmp.Compare(depth(a), depth(b)) })
	return out
}
