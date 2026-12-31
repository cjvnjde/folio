package tools

import (
	"archive/zip"
	"bytes"
	"cmp"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"

	"folio/internal/links"
	"folio/internal/vault"
)

// For the tools that read, a ZIP of the vault is like a folder: assets/Trip.zip/Day 1/map.png
// is a file in it. Nothing is unpacked for that, and nothing in there can be changed.
// duplicate_file takes one file out, to where the caller says. So it is the model that decides
// what becomes of an archive, and Folio knows nothing about those of single apps.

// IsZip tells whether a file is an archive, by its name.
func IsZip(name string) bool { return strings.EqualFold(path.Ext(name), ".zip") }

// archive is an open ZIP.
type archive struct {
	from  vault.Entry // the file of the vault, also for a ZIP in a ZIP
	path  string      // as that of a folder
	files []packed
	io.Closer
}

// packed is a file in a ZIP, with its path in there.
type packed struct {
	path string
	*zip.File
}

// The end of the name of an archive, in a path that goes on.
var zipEnd = regexp.MustCompile(`(?i)\.zip/`)

// inZip finds the archive that a path leads into, and the rest of the path. It is empty for
// the archive itself.
func (c *Call) inZip(ref string) (e vault.Entry, rest string, ok bool) {
	isZip := func(ref string) bool {
		e, ok = c.entry(ref)
		ok = ok && !e.Deleted && e.Kind == vault.KindAsset && IsZip(e.Path)
		return ok
	}
	if isZip(strings.TrimSuffix(ref, "/")) {
		return e, "", true
	}
	for _, at := range zipEnd.FindAllStringIndex(ref, -1) {
		if isZip(ref[:at[1]-1]) {
			return e, strings.Trim(ref[at[1]:], "/"), true
		}
	}
	return vault.Entry{}, "", false
}

// archive opens the ZIP that a path is in, and returns the rest of the path. A ZIP in it is
// opened too when the path leads into that one, or with whole when it is the end of the path.
// There is none for any other path.
func (c *Call) archive(ref string, whole bool) (*archive, string, error) {
	e, rest, ok := c.inZip(ref)
	if !ok {
		return nil, "", nil
	}
	f, e, err := c.asset(e.ID, 0)
	if err != nil {
		return nil, "", err
	}
	a, err := openZip(f, e.Size)
	if err != nil {
		f.Close()
		return nil, "", err
	}
	a.from, a.path, a.Closer = e, e.Path, f
	for {
		inner, below, ok := a.zipOn(rest)
		if !ok || below == "" && !whole {
			return a, rest, nil
		}
		data, err := inner.read(c.largest())
		if err == nil {
			var next *archive
			if next, err = openZip(bytes.NewReader(data), int64(len(data))); err == nil {
				next.from, next.path, next.Closer = a.from, a.path+"/"+inner.path, a.Closer
				a, rest = next, below
				continue
			}
		}
		a.Close()
		return nil, "", err
	}
}

func openZip(f io.ReaderAt, size int64) (*archive, error) {
	r, err := zip.NewReader(f, size)
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
		return nil, problem("unsupported", "This ZIP can't be read. It is damaged, or no ZIP at all.")
	}
	a := &archive{}
	for _, f := range r.File {
		name := f.Name
		if !utf8.ValidString(name) {
			// Old programs write the names like MS-DOS, and don't say so.
			name, _ = charmap.CodePage437.NewDecoder().String(name)
		}
		name = strings.TrimPrefix(path.Clean("/"+strings.ReplaceAll(name, `\`, "/")), "/")
		// macOS puts files of its own beside those of the owner.
		if f.FileInfo().IsDir() || strings.HasSuffix(f.Name, `\`) || name == "" || strings.HasPrefix(name, "__MACOSX/") || path.Base(name) == ".DS_Store" {
			continue
		}
		a.files = append(a.files, packed{name, f})
	}
	return a, nil
}

// zipOn finds a ZIP in this one that a path leads to or into, and the path below it.
func (a *archive) zipOn(name string) (packed, string, bool) {
	for at := range len(name) + 1 {
		if (at == len(name) || name[at] == '/') && IsZip(name[:at]) {
			if f, ok := a.file(name[:at]); ok {
				return f, strings.Trim(name[at:], "/"), true
			}
		}
	}
	return packed{}, "", false
}

// file finds one by its path, as At does it in the vault.
func (a *archive) file(name string) (packed, bool) {
	for _, form := range []func(string) string{strings.Clone, links.Form} {
		for _, name := range asPaths(name) {
			if i := slices.IndexFunc(a.files, func(f packed) bool { return form(f.path) == form(name) }); i >= 0 {
				return a.files[i], true
			}
		}
	}
	return packed{}, false
}

// asPaths are the paths that a model can mean, which also copies them from links.
func asPaths(name string) []string {
	if plain, err := url.PathUnescape(name); err == nil && plain != name {
		return []string{name, plain}
	}
	return []string{name}
}

// below lists what is in a folder of the archive, by default in all of it.
func (a *archive) below(folder string) ([]packed, error) {
	if folder == "" {
		return a.files, nil
	}
	for _, folder := range asPaths(folder) {
		inside := links.Form(folder) + "/"
		found := slices.DeleteFunc(slices.Clone(a.files), func(f packed) bool { return !strings.HasPrefix(links.Form(f.path), inside) })
		if len(found) > 0 {
			return found, nil
		}
	}
	return nil, a.missing()
}

func (a *archive) missing() error {
	return problem("not_found", "This is not in the ZIP. list shows what is, with "+a.path+" as the folder.")
}

// entry is a file as if it were one of the vault. It has no ID, because nothing can change it.
func (a *archive) entry(f packed) vault.Entry {
	return vault.Entry{Path: a.path + "/" + f.path, Kind: vault.FileKind(f.path), Size: int64(f.UncompressedSize64), EditedAt: f.Modified}
}

// read unpacks a file into the memory. What a ZIP says about its size can be wrong.
func (f packed) read(most int64) ([]byte, error) {
	large := problem("too_large", fmt.Sprintf("%s is larger than %d MiB, which is too much to read it out of a ZIP. The owner can unpack the ZIP and add this file by itself.", f.path, most>>20))
	switch {
	case f.Flags&1 != 0:
		return nil, problem("unsupported", "This ZIP has a password. The owner has to unpack it.")
	case f.UncompressedSize64 > uint64(most):
		return nil, large
	}
	r, err := f.Open()
	if errors.Is(err, zip.ErrAlgorithm) {
		return nil, problem("unsupported", "This ZIP is compressed in a way that Folio can't read. The owner can make an ordinary ZIP of the files.")
	}
	var data []byte
	if err == nil {
		defer r.Close()
		data, err = io.ReadAll(io.LimitReader(r, most+1))
	}
	if err != nil {
		return nil, problem("unsupported", f.path+" is damaged in this ZIP.")
	}
	if int64(len(data)) > most {
		return nil, large
	}
	return data, nil
}

// largest is the size of the largest file that may be saved. The memory has to hold it.
func (c *Call) largest() int64 { return cmp.Or(c.Limits.File, maxDownload) }

// unzipped reads a file in a ZIP of the vault, and returns that ZIP too. It is not ok when the
// path is not one of a file in a ZIP.
func (c *Call) unzipped(ref string) (file unpacked, ok bool, err error) {
	if _, rest, inside := c.inZip(ref); !inside || rest == "" {
		return unpacked{}, false, nil
	}
	a, name, err := c.archive(ref, false)
	if err != nil {
		return unpacked{}, true, err
	}
	defer a.Close()
	f, ok := a.file(name)
	if !ok {
		return unpacked{}, true, a.missing()
	}
	data, err := f.read(c.largest())
	if err != nil {
		return unpacked{}, true, err
	}
	return a.unpacked(f, data), true, nil
}

// ReadFileBytes reads the raw bytes of a live note, attachment, or file inside a ZIP,
// honoring linkOnly restrictions, staged edits, and maxBytes.
func (c *Call) ReadFileBytes(ref string, maxBytes int64) (string, []byte, error) {
	if file, inside, err := c.unzipped(ref); inside {
		if err != nil {
			return "", nil, err
		}
		if maxBytes > 0 && int64(len(file.data)) > maxBytes {
			return "", nil, problem("too_large", fmt.Sprintf("%s exceeds the size limit.", file.entry.Path))
		}
		return file.entry.Path, file.data, nil
	}
	doc, err := c.Find(Target{Ref: ref, State: InPlace})
	if err != nil {
		return "", nil, err
	}
	if doc.Kind == vault.KindFolder {
		return "", nil, problem("is_folder", "Pass file paths, not folders.")
	}
	if doc.Kind == vault.KindNote {
		note, err := c.Files.Read(doc.ID)
		if err != nil {
			return "", nil, err
		}
		if maxBytes > 0 && int64(len(note.Text)) > maxBytes {
			return "", nil, problem("too_large", fmt.Sprintf("%s exceeds the size limit.", note.Path))
		}
		return note.Path, []byte(note.Text), nil
	}
	f, e, err := c.Files.Asset(doc.ID)
	if err != nil {
		return "", nil, err
	}
	defer f.Close()
	if maxBytes > 0 && e.Size > maxBytes {
		return "", nil, problem("too_large", fmt.Sprintf("%s exceeds the size limit.", e.Path))
	}
	limit := e.Size
	if maxBytes > 0 && limit > maxBytes {
		limit = maxBytes
	}
	data := make([]byte, limit)
	if _, err := io.ReadFull(io.NewSectionReader(f, 0, limit), data); err != nil {
		return "", nil, err
	}
	return e.Path, data, nil
}

// unpacked is a file out of a ZIP, which is a vault.Content.
type unpacked struct {
	*bytes.Reader
	entry vault.Entry
	data  []byte
	zip   *archive // closed by now
	path  string   // in the ZIP
}

func (a *archive) unpacked(f packed, data []byte) unpacked {
	e := a.entry(f)
	e.Size = int64(len(data))
	return unpacked{bytes.NewReader(data), e, data, a, f.path}
}

func (unpacked) Close() error { return nil }

// note is a Markdown file as a note.
func (u unpacked) note() (vault.Document, error) {
	if u.entry.Kind != vault.KindNote {
		return vault.Document{}, problem("not_found", "This is not a note. Read it with read_asset.")
	}
	if len(u.data) > vault.MaxNoteBytes {
		return vault.Document{}, problem("too_large", "This text is too long for a note.")
	}
	if !utf8.Valid(u.data) || bytes.IndexByte(u.data, 0) >= 0 {
		return vault.Document{}, problem("unsupported", "This text is not in UTF-8, so it can't be read.")
	}
	return vault.Document{Entry: u.entry, Text: string(u.data)}, nil
}

// A link of a note in a ZIP to another file in there.
type packedLink struct {
	Link string `json:"link"` // as the note has it
	File string `json:"file"`
}

// links are those that lead nowhere anymore once the note is out of the ZIP.
func (u unpacked) links() []packedLink {
	paths := map[string]string{}
	for _, f := range u.zip.files {
		paths[f.path] = f.path
	}
	var out []packedLink
	for _, l := range links.NewIndex(paths).Links(string(u.data), u.path) {
		if l.ID != u.path {
			out = append(out, packedLink{l.Text, u.zip.path + "/" + l.ID})
		}
	}
	return out
}

// takeOut makes a new file of one in a ZIP, with the same bytes. For a note, it returns the
// links that lead nowhere then.
func (c *Call) takeOut(ch *Change, file unpacked, to string) ([]packedLink, error) {
	ch.EntityID, ch.Path, ch.RequiredEntry = newID("copy", ch.OpID), to, &file.zip.from
	if file.entry.Kind != vault.KindNote {
		ch.Kind, ch.Data, ch.Outside = vault.OpKindAsset, file.data, true
		return nil, nil
	}
	note, err := file.note()
	if err != nil {
		return nil, err
	}
	if err := foreign(to, note.Text); err != nil {
		return nil, err
	}
	ch.Kind, ch.FileKind, ch.Text = vault.OpKindCreate, vault.KindNote, note.Text
	return file.links(), nil
}

// contents lists the files in a ZIP or in a folder of it. Whoever looks into one for the first
// time learns here what can be done with it, so that no other request has to pay for that.
// It is not ok when the path is that of anything else.
func (c *Call) contents(ref, key string, offset int) (Fields, bool, error) {
	a, folder, err := c.archive(ref, true)
	if a == nil || err != nil {
		return nil, err != nil, err
	}
	defer a.Close()
	if _, isFile := a.file(folder); isFile {
		return nil, false, nil
	}
	files, err := a.below(folder)
	if err != nil {
		return nil, true, err
	}
	list := make([]Fields, len(files))
	for i, f := range files {
		list[i] = Fields{"path": a.path + "/" + f.path, "bytes": f.UncompressedSize64}
	}
	out, err := page(key, list, offset, pageSize)
	if err == nil && offset == 0 {
		out["about"] = c.aboutZip()
	}
	return out, true, err
}

func (c *Call) aboutZip() string {
	place := "assets next to the note that shows it"
	if c.Attachments != "" {
		place = c.Attachments
	}
	return "Read these paths like others: notes with read, other files with read_asset, and grep searches the whole ZIP or a folder in it. " +
		"Nothing in a ZIP can be changed, shown in a note or linked. If the owner wants to have something of it, copy each file that they need with duplicate_file and the path that fits: " +
		"a note to where it belongs, with a clean name, and any other file into the folder " + place + ". " +
		"Its bytes stay as they are, so don't write a text again to copy it. For a note, the answer names its links to other files of the ZIP. " +
		"Copy those that belong to it, then correct the links with patch_note, so that none leads nowhere. Leave out what the owner has no use for."
}

var errInZip = problem("in_zip", "This file is in a ZIP. Copy it out first with duplicate_file, and use the path of the copy.")

// missing tells why a tool can't use what a path stands for.
func (c *Call) missing(ref string) error {
	if _, rest, ok := c.inZip(ref); ok && rest != "" {
		return errInZip
	}
	return errNotFound
}
