package ai

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"io"
	"net/http"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/vault"
)

var readAttachment = tool{
	toolSpec: toolSpec{
		Name:        "read_attachment",
		Description: "Read a supported attachment when necessary. Use an onDemand files[].path or an exact asset path discovered through search_vault. For images and PDFs this adds media to the user message. For text this adds readOnly excerpts. Linking, embedding or resizing does not require this call.",
		Parameters: jsontext.Value(`{
  "type":"object","required":["path"],"additionalProperties":false,
  "properties":{
    "path":{"type":"string"}
  }
}`),
	},
	activity: "Reading an attachment…",
	lookup:   (*work).readAttachment,
}

type fileLink struct {
	Image    string `json:"image,omitempty"`
	OnDemand bool   `json:"onDemand,omitzero"`
	Path     string `json:"path"`
	Bytes    int64  `json:"bytes"`
	Markdown string `json:"markdown"`
	LinkOnly bool   `json:"linkOnly"`
}

func describeFile(from string, entry vault.Entry) fileLink {
	f := fileLink{Path: entry.Path, Bytes: entry.Size, Markdown: links.Markdown(from, entry.Path)}
	switch strings.ToLower(path.Ext(entry.Path)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg", canvasExt:
		f.Image = "!" + f.Markdown
	}
	return f
}

// attach adds the files of the request: read ones with their contents, the
// others with only a name and a link.
func (w *work) attach() error {
	seen := map[string]bool{w.DocumentID: true}
	for _, id := range slices.Concat(w.LinkIDs, w.AutoIDs, w.ContextIDs) {
		entry, ok := w.docs.Lookup(id)
		if !ok || seen[id] || entry.Deleted || entry.Kind == vault.KindFolder {
			return errContext
		}
		seen[id] = true
		f := describeFile(w.in.Document, entry)
		switch {
		case slices.Contains(w.LinkIDs, id):
			f.LinkOnly = true
		case slices.Contains(w.AutoIDs, id):
			f.OnDemand = true
			w.available[entry.Path] = entry
		default:
			if err := w.load(entry, w.excerptBytes()); err != nil {
				return err
			}
		}
		w.in.Files = append(w.in.Files, f)
	}
	return nil
}

// excerptBytes is how much text each file that the owner attached may take.
func (w *work) excerptBytes() int {
	return (12 << 10) / max(1, len(w.ContextIDs)+len(w.AutoIDs))
}

func (w *work) readAttachment(_ context.Context, args string) (any, error) {
	var q struct {
		Path string `json:"path"`
	}
	if err := arguments(args, &q); err != nil {
		return nil, err
	}
	if isCanvas(q.Path) {
		return nil, mistake("This is a canvas. Look at it with read_canvas.")
	}
	excerpt := w.excerptBytes()
	entry, offered := w.available[q.Path]
	if !offered {
		excerpt = 2048
		for _, file := range w.in.Files {
			if file.Path == q.Path && file.LinkOnly {
				return nil, mistake("This file is shared as a link only. Its contents are not available.")
			}
			if file.Path == q.Path {
				return nil, mistake("This file is already attached to the user message.")
			}
		}
		if len(w.in.Files) >= maxFiles {
			return nil, mistake("No more files can be attached to this request.")
		}
		tree, _ := w.docs.Tree()
		at := slices.IndexFunc(tree, func(e vault.Entry) bool {
			return e.Kind == vault.KindAsset && !e.Deleted && e.Path == q.Path
		})
		if at < 0 {
			return nil, mistake("Attachment not found. Check the exact path with search_vault, and read notes with read_note.")
		}
		entry = tree[at]
	}
	if err := w.load(entry, excerpt); err == errContext {
		return nil, mistake("This file cannot be read. Its format is not supported or it is too large.")
	} else if err != nil {
		return nil, err
	}
	delete(w.available, q.Path)
	if !offered {
		w.in.Files = append(w.in.Files, describeFile(w.in.Document, entry))
	}
	return map[string]string{"path": q.Path, "result": "Attached to user message as read-only context."}, nil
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
		w.media = append(w.media, imagePart(mime, data))
		w.in.Images = append(w.in.Images, name)
		w.mediaBytes += len(data)
	case "application/pdf":
		w.media = append(w.media, filePart(path.Base(name), mime, data))
		w.in.PDFs = append(w.in.PDFs, name)
		w.mediaBytes += len(data)
	default:
		if !textFile(name) || !strings.HasPrefix(mime, "text/") && !strings.EqualFold(path.Ext(name), ".svg") || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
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

// readAsset returns a file as the provider gets it, up to 2 MiB.
func readAsset(docs documents, entry vault.Entry) ([]byte, error) {
	const limit = 2 << 20
	if entry.Size > limit && raster(entry.Path) {
		return imagePreview(docs, entry)
	}
	if entry.Size > limit {
		return nil, errContext
	}
	f, current, err := docs.Asset(entry.ID)
	if err != nil {
		return nil, errContext
	}
	defer f.Close()
	if current.Hash != entry.Hash {
		return nil, errSnapshot
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit {
		return nil, errContext
	}
	return data, nil
}

func textFile(name string) bool {
	switch strings.ToLower(path.Ext(name)) {
	case ".svg", ".txt", ".csv", ".tsv", ".json", ".jsonc", ".jsonl", ".yaml", ".yml", ".xml", ".html", ".htm", ".md", ".mdx", ".log", ".rst",
		".toml", ".ini", ".cfg", ".conf", ".css", ".scss", ".sass", ".less", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte",
		".py", ".pyi", ".rb", ".php", ".go", ".rs", ".c", ".h", ".cc", ".hh", ".cpp", ".hpp", ".cxx", ".hxx", ".cs", ".java", ".kt", ".kts", ".swift", ".m", ".mm", ".scala",
		".sh", ".bash", ".zsh", ".fish", ".ps1", ".sql", ".lua", ".r", ".dart", ".ex", ".exs", ".erl", ".hrl", ".hs", ".clj", ".pl", ".pm", ".jl", ".groovy", ".zig",
		".proto", ".graphql", ".gql", ".diff", ".patch", ".tex", ".mod", ".sum":
		return true
	case "":
		switch strings.ToLower(path.Base(name)) {
		case "makefile", "dockerfile", "containerfile", "gemfile", "rakefile":
			return true
		}
	}
	return false
}
