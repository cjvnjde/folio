package tools

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"image"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/offset"
	"folio/internal/picture"
	"folio/internal/templates"
	"folio/internal/vault"
)

type downloadArgs struct {
	URL  string `json:"url" jsonschema:"Of the file itself, not of the page that offers it"`
	Path string `json:"path,omitempty" jsonschema:"Only where the owner wants it, such as Films/"`
	Note string `json:"note,omitempty" jsonschema:"The one that shows it, if not the open one"`
}

var download = Define(Tool{
	Name: "download",
	Description: "Save a picture, sound, PDF, DOCX/XLSX/PPTX/EPUB/IPYNB or text from the web, or a web page as a note. " +
		"Use only when keeping or embedding it (use open_url/grep to read). Link the returned path.",
	Activity: "Downloading…", Did: "Downloaded", Needs: []Scope{Web, Write}, Changes: true,
}, func(c *Call, in downloadArgs) (Fields, error) { return c.download(in, "") })

// The largest file, unless the owner allows less. The memory has to hold it.
const maxDownload = 64 << 20

// Download saves what is at an address. Without a path, title is for its name.
func (c *Call) Download(address, name, title string) (Fields, error) {
	return c.download(downloadArgs{URL: address, Path: name}, title)
}

func (c *Call) download(in downloadArgs, title string) (Fields, error) {
	address, name, note := in.URL, in.Path, c.Note
	var there vault.Entry
	cut := false
	// A repeated call has to be the same, so only the arguments of the model count.
	out, err := c.change("download", in, newFile, func(ch *Change) error {
		if in.Note != "" {
			e, err := c.file(in.Note)
			if err != nil {
				return err
			}
			if e.Kind != vault.KindNote {
				return problem("invalid_arguments", "Give the note that shows the file, and not a file.")
			}
			note = e.ID
		}
		most := int64(maxDownload)
		if c.Limits.File > 0 {
			most = min(most, c.Limits.File)
		}
		file, err := c.Web.file(c, address, extensionOf(name), most)
		if err != nil {
			return err
		}
		if e, ok := c.SameFile(file.data); ok && name == "" {
			there = e
			return errThere
		}
		cut = file.cut
		if ch.Path, err = c.placeFor(file, name, note, cmp.Or(title, file.name)); err != nil {
			return err
		}
		ch.Outside = true
		if vault.FileKind(ch.Path) == vault.KindAsset {
			ch.Kind, ch.EntityID, ch.Data = vault.OpKindAsset, newID("asset", ch.OpID), file.data
			return nil
		}
		if len(file.data) > vault.MaxNoteBytes {
			return problem("too_large", "This text is too long for a note.")
		}
		if err := foreign(ch.Path, string(file.data)); err != nil {
			return err
		}
		ch.Kind, ch.FileKind, ch.EntityID, ch.Text = vault.OpKindCreate, vault.KindNote, newID("note", ch.OpID), string(file.data)
		return nil
	})
	if err == errThere {
		out, err = Fields{"id": there.ID}, nil
	}
	if err != nil {
		return nil, err
	}
	if id, ok := out["id"].(string); ok {
		// Folio chose the name, so the caller has to learn it.
		if e, ok := c.Files.Lookup(id); ok {
			out["path"] = e.Path
		}
	}
	if cut {
		// As when it opens a page, so that it can tell the owner that the rest is missing.
		out["truncated"] = true
	}
	return out, nil
}

// foreign checks a new note whose text comes from outside. What an assistant follows are the
// owner's own words, and never those of a page or of an archive. For a skill that the owner
// wants from there, the assistant has to read it and to write its own.
func foreign(name, text string) error {
	switch {
	case templates.IsProject(name):
		return problem("invalid_destination", "A project note has the owner's own words. Save this under another name.")
	case templates.Followed(name):
		return problem("invalid_destination", "Skills and automations are followed like the owner's own words, so no text from outside is saved there as it is. If the owner asked for it, read all of it with open_url or read (see the guide, topic skills), and write it yourself with create_note.")
	}
	if words, ok := templates.Instructions(text); words != "" || !ok {
		return problem("unsupported", "This text has the property instructions, which is for the owner's own words. Save it as a file that ends in .txt.")
	}
	return nil
}

// errThere is for a file that the owner has already.
var errThere = problem("exists", "This file is there already.")

// SameFile is an attachment with this content, so that nothing is there twice.
func (c *Call) SameFile(data []byte) (vault.Entry, bool) {
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	tree, _ := c.Files.Tree()
	at := slices.IndexFunc(tree, func(e vault.Entry) bool { return e.Kind == vault.KindAsset && !e.Deleted && e.Hash == hash })
	if at < 0 {
		return vault.Entry{}, false
	}
	return tree[at], true
}

// fetched is a file of the web as it is saved.
type fetched struct {
	data      []byte
	name      string // without the extension
	extension string // for its content, without the dot
	cut       bool   // the page has more
}

// The extension of a sound for its type. Sites have several names for the same.
var soundFiles = map[string]string{
	"audio/mpeg": "mp3", "audio/mp3": "mp3",
	"audio/mp4": "m4a", "audio/m4a": "m4a", "audio/x-m4a": "m4a",
	"audio/aac": "aac", "audio/aacp": "aac",
	"audio/wav": "wav", "audio/wave": "wav", "audio/x-wav": "wav", "audio/vnd.wave": "wav",
	"audio/ogg": "ogg", "application/ogg": "ogg", "audio/opus": "ogg",
	"audio/flac": "flac", "audio/x-flac": "flac",
}

// The same for texts whose address has no name.
var textFiles = map[string]string{
	"text/csv": "csv", "text/tab-separated-values": "tsv", "application/json": "json", "application/xml": "xml", "text/xml": "xml",
	"text/vtt": "vtt", "application/x-subrip": "srt", "text/markdown": "md",
}

// These would run scripts when somebody opens them, so they are never saved as they are.
var withScripts = []string{"html", "htm", "xhtml", "svg"}

// Addresses with these lead to a page, also when they look like the name of a file.
var pageFiles = append([]string{"", "md", "php"}, withScripts...)

var firstSubtitle = regexp.MustCompile(`^\s*\d+\r?\n\d+:\d\d:\d\d[,.]\d+ --> `)

// file gets a file to save. wanted is the extension that the caller asks for, if any.
func (a *WebAccess) file(c *Call, address, wanted string, most int64) (fetched, error) {
	ctx := c.Context
	if u, err := url.Parse(address); err != nil || !webURL(u) {
		return fetched{}, errAddress
	}
	if _, ok := videoAt(address); ok {
		page, _, err := a.page(ctx, address, c.Since)
		switch {
		case err != nil:
			return fetched{}, err
		case wanted != "srt" && wanted != "vtt":
			// Markdown would put the lines together.
			page.text = strings.ReplaceAll(page.text, "\n[", "\n\n[")
			return c.asNote(page), nil
		case page.captions == nil:
			return fetched{}, problem("unsupported", "This video has no captions.")
		}
		return fetched{data: subtitleFile(page.captions, wanted), name: page.title, extension: wanted}, nil
	}
	known, _ := a.shelf.get(address)
	if _, ok := pubMedAddress(address); ok || known.html {
		page, _, err := a.page(ctx, address, c.Since)
		return c.asNote(page), err
	}
	got, err := again(ctx, func() (sent, error) {
		return a.receive(ctx, address, "*/*", func(kind, _ string) int64 {
			if isPage(kind) {
				return maxPage
			}
			return most
		})
	})
	if err != nil {
		return fetched{}, err
	}
	name := cmp.Or(got.name, nameOf(got.at.String()))
	named := extensionOf(name)
	out := fetched{data: got.body, name: strings.TrimSuffix(name, path.Ext(name))}
	switch wanted = cmp.Or(wanted, named); {
	case isPage(got.kind):
		if !slices.Contains(pageFiles, wanted) && isFile(wanted) {
			return fetched{}, problem("unsupported", "There is a web page at this address, and not the file. Look for the address of the file itself. To keep the page as a note, give a path that ends in .md.")
		}
		page, err := a.understand(ctx, got)
		if err == nil {
			page, err = a.accept(address, page)
		}
		return c.asNote(page), err
	case got.cut:
		return fetched{}, problem("too_large", fmt.Sprintf("The file is larger than %d MiB.", most>>20))
	case got.kind == "application/pdf":
		out.extension = "pdf"
	case webDocFormat(got) != "":
		format := webDocFormat(got)
		if err := document.Validate(ctx, format, got.body); err != nil {
			return fetched{}, problemOfDoc(err)
		}
		out.extension = string(format)
	case document.FormatOf("x."+wanted) != "":
		format := document.FormatOf("x." + wanted)
		if err := document.Validate(ctx, format, got.body); err != nil {
			return fetched{}, problemOfDoc(err)
		}
		out.extension = string(format)
	default:
		out.extension = mediaFile(got.body, got.contentType)
	}
	if out.extension != "" || !isText(got.kind) || strings.HasSuffix(got.kind, "svg+xml") {
		if out.extension == "" {
			return fetched{}, problem("unsupported", "This file can't be saved. Only pictures, sounds, PDFs, documents, texts and web pages can.")
		}
		return out, nil
	}
	if out.data = got.text(); !utf8.Valid(out.data) || bytes.IndexByte(out.data, 0) >= 0 || len(bytes.TrimSpace(out.data)) == 0 {
		return fetched{}, problem("unsupported", "This file has no text that can be read.")
	}
	switch {
	case vault.TextPath("x."+named) && !slices.Contains(withScripts, named):
		out.extension = named
	case firstSubtitle.Match(out.data):
		out.extension = "srt"
	default:
		out.extension = cmp.Or(textFiles[got.kind], "txt")
	}
	return out, nil
}

// mediaFile is the extension for a picture or sound. What the site says counts only for a
// sound that has nothing at its start to know it by, and never for text.
func mediaFile(data []byte, contentType string) string {
	kind := http.DetectContentType(data)
	if strings.HasPrefix(kind, "image/") && picture.Size(bytes.NewReader(data)) != (image.Point{}) {
		return strings.TrimPrefix(kind, "image/")
	}
	if kind == "application/octet-stream" || kind == "video/mp4" {
		kind, _, _ = mime.ParseMediaType(contentType)
	}
	return soundFiles[kind]
}

// asNote is a web page as Markdown, with where it comes from and when it was read.
func (c *Call) asNote(page source) fetched {
	// Only without quotes is a date one for the lists of notes.
	date := func(day string) *yaml.Node { return &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!timestamp", Value: day} }
	about := struct {
		Source    string     `yaml:"source"`
		Published *yaml.Node `yaml:"published,omitempty"`
		Saved     *yaml.Node `yaml:"saved"`
	}{Source: page.url, Saved: date(page.read.In(c.Now.Location()).Format(time.DateOnly))}
	if day, _, _ := strings.Cut(page.date, "T"); validDay(day) {
		about.Published = date(day)
	}
	head, err := yaml.Marshal(about)
	if err != nil {
		head = nil // It is a page all the same.
	}
	text := "---\n" + string(head) + "---\n" + page.text + "\n"
	return fetched{data: []byte(text), name: cmp.Or(page.title, nameOf(page.url)), extension: "md", cut: page.cut}
}

func validDay(day string) bool {
	_, err := time.Parse(time.DateOnly, day)
	return err == nil
}

func extensionOf(name string) string {
	return strings.ToLower(strings.TrimPrefix(path.Ext(name), "."))
}

// isFile tells whether a file with this extension is one that can be saved. Other names
// have a dot too, such as a page about version 1.2.
func isFile(extension string) bool {
	name := "x." + extension
	return extension == "pdf" || extension == "md" || document.Supported(name) || IsPictureFile(name) || vault.TextPath(name) || slices.Contains(slices.Collect(maps.Values(soundFiles)), extension)
}

// placeFor is the path for a new file. Without a folder in its name, it goes where the app
// keeps the files of the note.
func (c *Call) placeFor(file fetched, name, note, title string) (string, error) {
	folder, ok := strings.CutSuffix(name, "/")
	if e, there := At(c.Files, folder); there && e.Kind == vault.KindFolder {
		ok = true
	}
	if name != "" && !ok {
		had := extensionOf(name)
		switch text := vault.TextPath("x." + file.extension); {
		case had == file.extension, had == "jpg" && file.extension == "jpeg":
		case text && vault.TextPath(name) && !slices.Contains(withScripts, had):
			// The owner knows best what kind of text it is.
		case isFile(had):
			name = strings.TrimSuffix(name, path.Ext(name)) + "." + file.extension
		default:
			name += "." + file.extension
		}
		if file.extension != "md" && !strings.Contains(name, "/") {
			name = path.Join(c.assets(note), name)
		}
		return c.destination(name)
	}
	if name == "" {
		if folder = c.assets(note); file.extension == "md" {
			folder = c.besides(note)
		}
	}
	return c.destination(c.unusedIn(folder, title, file.extension))
}

// besides is the folder of a note, and without one the default folder or the top.
func (c *Call) besides(id string) string {
	if note, ok := c.Files.Lookup(id); ok && id != "" && path.Dir(note.Path) != "." {
		return path.Dir(note.Path)
	}
	return cmp.Or(c.Home, c.Folder)
}

// assets is where the app keeps the attachments of a note, and without one those of the
// root.
func (c *Call) assets(note string) string {
	if c.Attachments != "" && Inside(c.Folder, c.Attachments) {
		return c.Attachments
	}
	return path.Join(c.besides(note), "assets")
}

// What can't be in the name of a file, or would need an escape in Markdown.
var notInName = regexp.MustCompile(`[^\p{L}\p{N}\p{M} ,'’-]+`)

// NameOf is a title without what can't be in the name of a file.
func NameOf(title string) string {
	return strings.Join(strings.Fields(notInName.ReplaceAllString(title, " ")), " ")
}

// Unused is a path for a new attachment of the open note that no file has.
func (c *Call) Unused(title, extension string) string {
	return c.unusedIn(c.assets(c.Note), title, extension)
}

func (c *Call) unusedIn(folder, title, extension string) string {
	name := strings.Trim(offset.Left(NameOf(title), 80), " ,'’-")
	switch {
	case name != "":
	case IsPictureFile("." + extension):
		name = "Picture"
	default:
		name = "File"
	}
	taken := map[string]bool{}
	tree, _ := c.Files.Tree()
	for _, e := range tree {
		if !e.Deleted {
			taken[links.Fold(e.Path)] = true
		}
	}
	full := path.Join(folder, name+"."+extension)
	for n := 2; taken[links.Fold(full)]; n++ {
		full = path.Join(folder, fmt.Sprintf("%s (%d).%s", name, n, extension))
	}
	return full
}
