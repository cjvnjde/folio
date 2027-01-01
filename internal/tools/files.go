package tools

import (
	"bytes"
	"context"
	"io"
	"net/url"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/vault"
)

// Files is the vault as a caller may see it. It has no way to change anything.
// The vault's store is one without limits.
type Files interface {
	Tree() ([]vault.Entry, int64)
	Lookup(id string) (vault.Entry, bool)
	Read(id string) (vault.Document, error)
	Asset(id string) (vault.Content, vault.Entry, error)
	AssetVersion(id string, revision int64) (vault.Content, vault.Entry, error)
	Find(ctx context.Context, query, folder, tag string) []vault.Hit
	SemanticSearch(ctx context.Context, query, folder string) ([]vault.Hit, error)
	Tags() []vault.Tag
	Links(id string) vault.References
	History(id string, before int64, limit int) ([]vault.Revision, error)
	Relocate(text, from, to string) string
	// Folds are the sections of a note that show other than its Markdown says.
	Folds(id string) (map[string]bool, error)
	// EntrySizes are the chosen block sizes of a note or file.
	EntrySizes(id string) ([]vault.KeptSize, error)
}

// Within limits what a caller sees to one folder, so that no tool has to check
// it. Everything is there if the folder is empty.
func Within(files Files, folder string) Files {
	if folder == "" {
		return files
	}
	return scoped{files, folder}
}

type scoped struct {
	Files
	folder string
}

func (s scoped) sees(path string) bool { return Inside(s.folder, path) }

func (s scoped) Tree() ([]vault.Entry, int64) {
	entries, _ := s.Files.Tree()
	// The cursor would tell about changes elsewhere.
	return slices.DeleteFunc(entries, func(e vault.Entry) bool { return !s.sees(e.Path) }), 0
}

func (s scoped) Lookup(id string) (vault.Entry, bool) {
	e, ok := s.Files.Lookup(id)
	if !ok || !s.sees(e.Path) {
		return vault.Entry{}, false
	}
	return e, true
}

func (s scoped) Read(id string) (vault.Document, error) {
	doc, err := s.Files.Read(id)
	if err != nil || !s.sees(doc.Path) {
		return vault.Document{}, vault.ErrNotFound
	}
	return doc, nil
}

func (s scoped) Asset(id string) (vault.Content, vault.Entry, error) {
	f, e, err := s.Files.Asset(id)
	if err != nil {
		return nil, vault.Entry{}, err
	}
	if !s.sees(e.Path) {
		f.Close()
		return nil, vault.Entry{}, vault.ErrNotFound
	}
	return f, e, nil
}

// AssetVersion needs both the file and the version in the folder.
func (s scoped) AssetVersion(id string, revision int64) (vault.Content, vault.Entry, error) {
	if _, ok := s.Lookup(id); !ok {
		return nil, vault.Entry{}, vault.ErrNotFound
	}
	f, e, err := s.Files.AssetVersion(id, revision)
	if err != nil {
		return nil, vault.Entry{}, err
	}
	if !s.sees(e.Path) {
		f.Close()
		return nil, vault.Entry{}, vault.ErrNotFound
	}
	return f, e, nil
}

func (s scoped) Folds(id string) (map[string]bool, error) {
	if _, ok := s.Lookup(id); !ok {
		return nil, vault.ErrNotFound
	}
	return s.Files.Folds(id)
}

func (s scoped) EntrySizes(id string) ([]vault.KeptSize, error) {
	if _, ok := s.Lookup(id); !ok {
		return nil, vault.ErrNotFound
	}
	return s.Files.EntrySizes(id)
}

func (s scoped) hits(found []vault.Hit) []vault.Hit {
	return slices.DeleteFunc(found, func(h vault.Hit) bool { return !s.sees(h.Path) })
}

func (s scoped) Find(ctx context.Context, query, folder, tag string) []vault.Hit {
	return s.hits(s.Files.Find(ctx, query, folder, tag))
}

func (s scoped) SemanticSearch(ctx context.Context, query, folder string) ([]vault.Hit, error) {
	found, err := s.Files.SemanticSearch(ctx, query, folder)
	return s.hits(found), err
}

// Tags leaves out the notes elsewhere, so that a tag never hints at them.
func (s scoped) Tags() []vault.Tag {
	var tags []vault.Tag
	for _, tag := range s.Files.Tags() {
		tag.Notes = slices.DeleteFunc(slices.Clone(tag.Notes), func(id string) bool {
			_, ok := s.Lookup(id)
			return !ok
		})
		if len(tag.Notes) > 0 {
			tags = append(tags, tag)
		}
	}
	return tags
}

func (s scoped) Links(id string) vault.References {
	before, ok := s.Lookup(id)
	if !ok {
		return vault.References{}
	}
	refs := s.Files.Links(id)
	// The file can leave the folder while the links are collected.
	if now, ok := s.Lookup(id); !ok || now != before {
		return vault.References{}
	}
	return vault.References{Inbound: s.hits(refs.Inbound), Outbound: s.hits(refs.Outbound)}
}

// History leaves only the number of a version that was elsewhere.
func (s scoped) History(id string, before int64, limit int) ([]vault.Revision, error) {
	if _, ok := s.Lookup(id); !ok {
		return nil, vault.ErrNotFound
	}
	rows, err := s.Files.History(id, before, limit)
	if _, ok := s.Lookup(id); err != nil || !ok {
		return nil, vault.ErrNotFound
	}
	for i, r := range rows {
		if !s.sees(r.Path) {
			rows[i] = vault.Revision{Entry: vault.Entry{Revision: r.Revision}}
		}
	}
	return rows, nil
}

// Inside tells whether a path is in a folder, which is the whole vault if
// empty. Never clean an invalid path into or out of a folder.
func Inside(folder, path string) bool {
	return (folder == "" || path == folder || strings.HasPrefix(path, folder+"/")) && vault.ValidPath(path)
}

// entry finds a file or folder by what a model has of it: its ID, its path from
// the root of the vault, or a copied link. It can be in the trash only by ID.
func (c *Call) entry(ref string) (vault.Entry, bool) {
	if e, ok := c.Files.Lookup(ref); ok {
		return e, true
	}
	// No path of the vault starts with a slash or has a colon.
	if page, ok := linked(ref); ok {
		tree, _ := c.Files.Tree()
		found := slices.DeleteFunc(tree, func(e vault.Entry) bool { return e.Kind == vault.KindFolder || !vault.LinksTo(page, e.ID) })
		// Don't guess when an old short code fits several files.
		if len(found) != 1 || found[0].Deleted {
			return vault.Entry{}, false
		}
		return found[0], true
	}
	names := []string{ref, strings.TrimPrefix(ref, "/")}
	// Without a name, it would be the folder of the page.
	if strings.Trim(ref, "./") != "" {
		if e, ok := c.Files.Lookup(c.Note); ok {
			// As it is written in the page that the owner has open.
			names = append(names, path.Join(path.Dir(e.Path), ref))
		} else if c.Home != "" {
			names = append(names, path.Join(c.Home, ref))
		}
	}
	var paths []string
	for _, name := range names {
		paths = append(paths, name)
		if plain, err := url.PathUnescape(name); err == nil && plain != name {
			paths = append(paths, plain)
		}
	}
	return At(c.Files, paths...)
}

// At finds what is at the first of some paths. Without an exact match, the accents of a
// name can have another form, as in links: a model writes "ü" as one letter, also when
// the file has a "u" with a separate mark. Several files that look the same are none.
func At(files Files, paths ...string) (vault.Entry, bool) {
	tree, _ := files.Tree()
	tree = slices.DeleteFunc(tree, func(e vault.Entry) bool { return e.Deleted })
	for _, name := range paths {
		if i := slices.IndexFunc(tree, func(e vault.Entry) bool { return e.Path == name }); i >= 0 {
			return tree[i], true
		}
	}
	for _, name := range paths {
		form := links.Form(name)
		alike := slices.DeleteFunc(slices.Clone(tree), func(e vault.Entry) bool { return links.Form(e.Path) != form })
		if len(alike) == 1 {
			return alike[0], true
		}
		if len(alike) > 1 {
			break
		}
	}
	return vault.Entry{}, false
}

var errNotFound = problem("not_found", "Not found. Use an ID, an exact path from the root of the vault, or a copied link. Find paths with list or search.")

// file finds a live note or attachment.
func (c *Call) file(ref string) (vault.Entry, error) {
	e, ok := c.entry(ref)
	if !ok || e.Deleted || e.Kind == vault.KindFolder {
		return vault.Entry{}, c.missing(ref)
	}
	return e, nil
}

// note reads a live note.
func (c *Call) note(ref string) (vault.Document, error) {
	e, err := c.file(ref)
	if err != nil {
		return vault.Document{}, err
	}
	if e.Kind != vault.KindNote {
		return vault.Document{}, problem("not_found", "This is not a note. Read attachments with read_asset, and canvases with read_canvas.")
	}
	doc, err := c.Files.Read(e.ID)
	if _, ok := AsProblem(err); ok {
		return vault.Document{}, err
	}
	if err != nil || doc.Kind != vault.KindNote || doc.Deleted {
		return vault.Document{}, errNotFound
	}
	return doc, nil
}

// text reads a live note or text attachment.
func (c *Call) text(ref string) (vault.Document, error) {
	e, err := c.file(ref)
	if err != nil {
		return vault.Document{}, err
	}
	if e.Kind == vault.KindNote {
		return c.note(ref)
	}
	if !vault.TextPath(e.Path) {
		return vault.Document{}, problem("not_found", "This file has no text that you can change. Change canvases with edit_canvas.")
	}
	if e.Size > vault.MaxNoteBytes {
		return vault.Document{}, problem("too_large", "This file is too large to change.")
	}
	f, e, err := c.Files.Asset(e.ID)
	if _, ok := AsProblem(err); ok {
		return vault.Document{}, err
	}
	if err != nil {
		return vault.Document{}, errNotFound
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		return vault.Document{}, err
	}
	if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
		return vault.Document{}, problem("unsupported", "This file can't be changed, because its text is not in UTF-8.")
	}
	return vault.Document{Entry: e, Text: string(data)}, nil
}

// folder is the one to look in. Without a name, it is all that the caller can see.
func (c *Call) folder(name string) (string, error) {
	name, err := c.below(name)
	if err != nil || name == c.Folder {
		return name, err
	}
	if e, ok := At(c.Files, name); !ok || e.Kind != vault.KindFolder {
		return "", problem("not_found", "There is no folder "+name+". Find its path with list.")
	}
	return name, nil
}

// below is the path of a folder that can be gone, as for what is in the trash.
func (c *Call) below(name string) (string, error) {
	if name = strings.Trim(name, "/"); name == "" {
		return c.Folder, nil
	}
	if e, ok := At(c.Files, name); ok {
		name = e.Path
	}
	if !Inside(c.Folder, name) {
		return "", problem("invalid_folder", "Use the path of a folder from the root of the vault.")
	}
	return name, nil
}

// destination checks that a file may be put at a path, and returns the path to use. The
// folder of a limited caller itself belongs to the owner.
func (c *Call) destination(name string) (string, error) {
	name = Place(c.Files, name)
	if !Inside(c.Folder, name) || name == c.Folder {
		return "", problem("invalid_destination", "Use a path from the root of the vault, such as Trips/Porto.md, that you may write to.")
	}
	return name, nil
}

// Place is a path for a file, with the folders that are there already as their names are
// written. Another form of an accent would make a second folder that looks the same.
func Place(files Files, name string) string {
	if !vault.ValidPath(name) {
		return name
	}
	for folder := path.Dir(name); folder != "."; folder = path.Dir(folder) {
		if e, ok := At(files, folder); ok {
			return e.Path + name[len(folder):]
		}
	}
	return name
}

// Free makes sure that a file of this kind can be put at a path, under the same rules as
// in the vault, and that its name doesn't look the same as that of another file. own is
// the ID of the file that gets the path, if it is there already.
func Free(files Files, name string, kind vault.Kind, own string) error {
	if !vault.ValidPath(name) {
		return problem("invalid_destination", "This is not a valid path.")
	}
	if kind != vault.KindFolder && kind != vault.FileKind(name) {
		return problem("invalid_destination", "The path of a note ends in .md, and that of no other file.")
	}
	form := links.Form(name)
	tree, _ := files.Tree()
	for _, e := range tree {
		inside := strings.HasPrefix(form, links.Form(e.Path)+"/")
		switch {
		case e.Deleted:
		case e.ID == own && inside:
			return problem("invalid_destination", "A file or folder can't be moved inside itself.")
		case e.ID == own:
		case links.Form(e.Path) == form:
			return problem("exists", "There is already a file or folder at "+e.Path+". Choose another path.")
		case inside && e.Kind != vault.KindFolder:
			return problem("invalid_destination", e.Path+" is not a folder.")
		}
	}
	return nil
}
