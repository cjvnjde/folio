package ai

import (
	"context"
	"encoding/base64"
	"encoding/json/jsontext"
	"io"
	"path"
	"slices"
	"strings"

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
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg":
		f.Image = "!" + f.Markdown
	}
	return f
}

func (w *work) readAttachment(_ context.Context, args string) (any, error) {
	var q struct {
		Path string `json:"path"`
	}
	if err := arguments(args, &q); err != nil {
		return nil, err
	}
	entry, offered := w.available[q.Path]
	if !offered {
		for _, file := range w.in.Files {
			if file.Path == q.Path && file.LinkOnly {
				return nil, mistake("This file is shared as a link only. Its contents are not available.")
			}
			if file.Path == q.Path {
				return nil, mistake("This file is already attached to the user message.")
			}
		}
		if len(w.in.Files) >= 6 {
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
	if err := w.load(entry); err == errContext {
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

func (w *work) include(name, text string, budget int) {
	parts, omitted := retrieve(name, text, w.Prompt, budget)
	w.in.ReadOnly = append(w.in.ReadOnly, parts...)
	if omitted {
		w.in.Omissions = append(w.in.Omissions, "Only relevant excerpts of "+name+" were included.")
	}
}

func (s *Service) attachment(entry vault.Entry) ([]byte, error) {
	const limit = 2 << 20
	if entry.Size > limit && raster(entry.Path) {
		return s.imagePreview(entry)
	}
	if entry.Size > limit {
		return nil, errContext
	}
	f, current, err := s.docs.Asset(entry.ID)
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

func dataURL(mime string, data []byte) string {
	var url strings.Builder
	url.Grow(len("data:;base64,") + len(mime) + base64.StdEncoding.EncodedLen(len(data)))
	url.WriteString("data:")
	url.WriteString(mime)
	url.WriteString(";base64,")
	encoder := base64.NewEncoder(base64.StdEncoding, &url)
	encoder.Write(data)
	encoder.Close()
	return url.String()
}
