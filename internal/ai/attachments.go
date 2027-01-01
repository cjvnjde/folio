package ai

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/pdf"
	"folio/internal/sheet"
	"folio/internal/tools"
	"folio/internal/vault"
)

type fileLink struct {
	Image    string `json:"image,omitempty"`
	OnDemand bool   `json:"onDemand,omitzero"`
	Path     string `json:"path"`
	Bytes    int64  `json:"bytes"`
	Markdown string `json:"markdown"`
	LinkOnly bool   `json:"linkOnly"`
	// Hash is that of a file whose content goes along.
	Hash string `json:"hash,omitempty"`
}

func describeFile(from string, entry vault.Entry) fileLink {
	f := fileLink{Path: entry.Path, Bytes: entry.Size, Markdown: links.Markdown(from, entry.Path)}
	if tools.IsPictureFile(entry.Path) || tools.IsCanvas(entry.Path) || sheet.Is(entry.Path) {
		f.Image = "!" + f.Markdown
	}
	return f
}

// openFile is the file that the owner has open, over the page or without one.
type openFile struct {
	Path     string `json:"path"`
	Bytes    int64  `json:"bytes"`
	Markdown string `json:"markdown"`
	Page     int    `json:"page,omitzero"`
	Selected string `json:"selected,omitempty"`
}

// showOpen tells which file the owner has open. It can be gone when a message waited.
func (w *work) showOpen() {
	if w.Open == nil {
		return
	}
	entry, ok := w.staged.Lookup(w.Open.ID)
	if !ok || entry.Deleted || entry.Kind != vault.KindAsset {
		return
	}
	f := describeFile(w.in.Document, entry)
	w.in.Open = &openFile{f.Path, f.Bytes, f.Markdown, w.Open.Page, w.Open.Selected}
}

// aboutFolders goes along with a message that names some. In the instructions, it would cost
// a little in every chat.
const aboutFolders = "folders are those of the vault that the owner means with @path/ in instruction. What they want created or saved there gets a path in that folder, and is a new file with a free name: never change one that is there instead, unless they mean that one. list shows what is in it. Name one in your answer as @path/ too: it shows as a label."

// attach adds the files of the request: read ones with their contents, the
// others with only a name and a link. A folder is only named.
func (w *work) attach() error {
	seen := map[string]bool{w.noteID(): true}
	for _, id := range slices.Concat(w.LinkIDs, w.AutoIDs, w.ContextIDs) {
		entry, ok := w.staged.Lookup(id)
		if !ok || seen[id] || entry.Deleted {
			return errContext
		}
		seen[id] = true
		if entry.Kind == vault.KindFolder {
			if !slices.Contains(w.AutoIDs, id) {
				return errContext
			}
			w.in.Folders, w.in.AboutFolders = append(w.in.Folders, entry.Path), aboutFolders
			continue
		}
		f := describeFile(w.in.Document, entry)
		switch {
		case slices.Contains(w.LinkIDs, id):
			f.LinkOnly, w.linkOnly[id] = true, true
		case slices.Contains(w.AutoIDs, id), sheet.Is(entry.Path):
			f.OnDemand = true // read_asset knows what the formulas of a sheet give.
		default:
			if err := w.load(entry, w.excerptBytes()); err != nil {
				return err
			}
			f.Hash = w.hash(id)
		}
		w.in.Files = append(w.in.Files, f)
	}
	return nil
}

// excerptBytes is how much text each file that the owner attached may take.
func (w *work) excerptBytes() int {
	return (12 << 10) / max(1, len(w.ContextIDs)+len(w.AutoIDs))
}

// load reads a note or attachment into the input. The entry is from when it
// was offered: a file that changed since then needs a fresh request.
func (w *work) load(entry vault.Entry, excerpt int) error {
	if now, ok := w.docs.Lookup(entry.ID); !ok || now != entry {
		return errSnapshot
	}
	switch entry.Kind {
	case vault.KindNote:
		doc, err := w.docs.Read(entry.ID)
		if err != nil || doc.Entry != entry {
			return errSnapshot
		}
		w.include(entry.Path, doc.Text, excerpt)
		return nil
	case vault.KindAsset:
		data, err := readAsset(w.docs, entry)
		if err != nil {
			return err
		}
		return w.loadAsset(entry.Path, data, excerpt)
	}
	return errContext
}

// loadAsset goes by the contents of a file. Its name only has to agree.
func (w *work) loadAsset(name string, data []byte, excerpt int) error {
	mime := http.DetectContentType(data)
	if (mime == "application/pdf") != strings.EqualFold(path.Ext(name), ".pdf") {
		return errContext
	}
	switch mime {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		w.addPicture(name, mime, data)
	case "application/pdf":
		// The reader has a time limit of its own.
		text, err := tools.TextOfPDF(context.Background(), w.pdfs, data)
		if problem, ok := tools.AsProblem(err); ok {
			// The question can be about more than this file.
			w.in.Omissions = append(w.in.Omissions, name+" was left out: "+problem.Message)
			return nil
		} else if err != nil {
			return err
		}
		w.include(name, text, excerpt)
	default:
		if document.Supported(name) {
			text, _, err := tools.TextOfDocument(context.Background(), name, data)
			if problem, ok := tools.AsProblem(err); ok {
				w.in.Omissions = append(w.in.Omissions, name+" was left out: "+problem.Message)
				return nil
			} else if err != nil {
				return err
			}
			w.include(name, text, excerpt)
			return nil
		}
		if !tools.TextFile(name, mime) || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return errContext
		}
		w.include(name, string(data), excerpt)
	}
	return nil
}

// include adds a text, or the parts of a long one that suit the instruction.
func (w *work) include(name, text string, budget int) {
	parts, omitted := retrieve(name, text, w.Prompt, budget)
	w.in.ReadOnly = append(w.in.ReadOnly, parts...)
	if omitted {
		w.in.Omissions = append(w.in.Omissions, "Only relevant excerpts of "+name+" were included.")
	}
}

// The most that one picture has when the provider gets it, and a text file.
const maxMedia = 2 << 20

// readAsset returns a file as the provider gets it: a smaller copy of a large
// picture, and nothing of any other large file.
func readAsset(docs tools.Files, entry vault.Entry) ([]byte, error) {
	f, current, err := docs.Asset(entry.ID)
	if err != nil {
		return nil, errContext
	}
	defer f.Close()
	if current.Hash != entry.Hash {
		return nil, errSnapshot
	}
	limit := int64(maxMedia)
	if strings.EqualFold(path.Ext(entry.Path), ".pdf") || document.Supported(entry.Path) {
		// Its text is much shorter.
		limit = pdf.MaxBytes
	}
	if entry.Size > limit {
		head := make([]byte, 512)
		if _, err := io.ReadFull(f, head); err != nil || !tools.IsPicture(http.DetectContentType(head)) {
			return nil, errContext
		}
		data, err := tools.Preview(f)
		if err != nil {
			return nil, errContext
		}
		return data, nil
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errContext
	}
	return data, nil
}
