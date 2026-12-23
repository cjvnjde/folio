package tools

import (
	"encoding/base64"
	"io"
	"net/http"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"folio/internal/offset"
	"folio/internal/vault"
)

type assetArgs struct {
	refArgs
	Offset   int64 `json:"offset,omitempty" jsonschema:"nextOffset of the part before, in bytes"`
	Expected int64 `json:"expectedRevision,omitempty" jsonschema:"Revision of the first part, to notice a change in between"`
}

// The most that one part has of a text, and of the start that tells its type.
const textPart, typeBytes = 512 << 10, 512

var readAsset = Define(Tool{
	Name:        "read_asset",
	Description: "Read an attachment. Pictures are shown to you, and PDFs where that is possible. Text files come as text, long ones in parts. Not needed to link a file or show it in a note. Use read_canvas for canvases.",
	Activity:    "Reading an attachment…", Needs: []Scope{Read},
}, func(c *Call, in assetArgs) (Fields, error) {
	e, err := c.file(in.ID)
	if err != nil {
		return nil, err
	}
	if e.Kind != vault.KindAsset {
		return nil, problem("not_found", "This is a note. Use read.")
	}
	changed := problem("stale_revision", "The file changed. Read it from the start.")
	if in.Expected != 0 && in.Expected != e.Revision {
		return nil, changed
	}
	if in.Offset < 0 || in.Offset > e.Size {
		return nil, problem("invalid_offset", "Pass nextOffset unchanged.")
	}
	f, current, err := c.Files.Asset(e.ID)
	if _, ok := AsProblem(err); ok {
		return nil, err
	}
	if err != nil {
		return nil, errNotFound
	}
	defer f.Close()
	if current != e {
		return nil, changed
	}
	out := Fields{"entry": c.describe(e)}
	part := func(size int64) ([]byte, error) {
		data := make([]byte, min(size, e.Size-in.Offset))
		_, err := io.ReadFull(io.NewSectionReader(f, in.Offset, int64(len(data))), data)
		return data, err
	}
	next := func(size int) {
		if at := in.Offset + int64(size); at < e.Size {
			out["nextOffset"] = at
		}
	}
	head := make([]byte, min(typeBytes, e.Size))
	if _, err := io.ReadFull(io.NewSectionReader(f, 0, int64(len(head))), head); err != nil {
		return nil, err
	}
	mime := http.DetectContentType(head)
	if IsCanvas(e.Path) && c.Limits.Raw == 0 {
		return nil, problem("unsupported", "This is a canvas. Look at it with read_canvas.")
	}
	if TextFile(e.Path, mime) {
		size := textPart
		if c.Limits.Text > 0 {
			size = c.Limits.Text
		}
		data, err := part(int64(size))
		if err != nil {
			return nil, err
		}
		text := string(data)
		if in.Offset+int64(len(data)) < e.Size {
			text = wholeText(text)
		}
		if utf8.ValidString(text) && !strings.Contains(text, "\x00") {
			out["text"] = text
			next(len(text))
			return out, nil
		}
	}
	shown := false
	if in.Offset == 0 {
		var media Media
		if media, shown = c.look(f, e, mime); shown {
			c.Media = append(c.Media, media)
		}
	}
	if c.Limits.Raw > 0 {
		data, err := part(c.Limits.Raw)
		if err != nil {
			return nil, err
		}
		out["dataBase64"] = base64.StdEncoding.EncodeToString(data)
		next(len(data))
	} else if !shown {
		return nil, problem("unsupported", "This file cannot be read. Its format is not supported or it is too large.")
	}
	return out, nil
})

// look returns a file that the model can see.
func (c *Call) look(f io.ReaderAt, e vault.Entry, mime string) (Media, bool) {
	pdf := mime == "application/pdf" && c.Limits.Documents && strings.EqualFold(path.Ext(e.Path), ".pdf")
	if !IsPicture(mime) && !pdf {
		return Media{}, false
	}
	if e.Size > c.Limits.Picture {
		if pdf {
			return Media{}, false
		}
		data, err := Preview(f)
		return Media{e.Path, "image/jpeg", data}, err == nil
	}
	data := make([]byte, e.Size)
	if _, err := io.ReadFull(io.NewSectionReader(f, 0, e.Size), data); err != nil {
		return Media{}, false
	}
	return Media{e.Path, mime, data}, true
}

// wholeText leaves out a character or line break that goes on in the next part.
func wholeText(text string) string {
	for n := len(text); n > 0 && n > len(text)-utf8.UTFMax; n-- {
		if last := text[:n]; utf8.ValidString(last[max(0, n-utf8.UTFMax):]) || validEnd(last) {
			return offset.Left(last, len(last))
		}
	}
	return text
}

func validEnd(text string) bool {
	r, size := utf8.DecodeLastRuneInString(text)
	return r != utf8.RuneError || size > 1
}

var textExts = strings.Fields(`
	.svg .txt .csv .tsv .json .jsonc .jsonl .yaml .yml .xml .html .htm .md .mdx .log .rst .toml .ini .cfg .conf
	.css .scss .sass .less .js .jsx .mjs .cjs .ts .tsx .mts .cts .vue .svelte .py .pyi .rb .php .go .rs .c .h .cc
	.hh .cpp .hpp .cxx .hxx .cs .java .kt .kts .swift .m .mm .scala .sh .bash .zsh .fish .ps1 .sql .lua .r .dart
	.ex .exs .erl .hrl .hs .clj .pl .pm .jl .groovy .zig .proto .graphql .gql .diff .patch .tex .mod .sum
`)

// TextFile tells whether a file is text, by its name and the type of its content.
func TextFile(name, mime string) bool {
	ext := strings.ToLower(path.Ext(name))
	if !strings.HasPrefix(mime, "text/") && ext != ".svg" {
		return false
	}
	if ext == "" {
		return slices.Contains([]string{"makefile", "dockerfile", "containerfile", "gemfile", "rakefile"}, strings.ToLower(path.Base(name)))
	}
	return slices.Contains(textExts, ext)
}
