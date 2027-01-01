package tools

import (
	"bytes"
	"encoding/base64"
	"io"
	"net/http"
	"path"
	"strings"
	"unicode/utf8"

	"folio/internal/document"
	"folio/internal/pdf"
	"folio/internal/sheet"
	"folio/internal/vault"
)

type assetArgs struct {
	refArgs
	Offset   int64 `json:"offset,omitempty" jsonschema:"nextOffset of the part before, in bytes"`
	Expected int64 `json:"expectedRevision,omitempty" jsonschema:"Revision of the first part, to notice changes"`
	Revision int64 `json:"revision,omitempty" jsonschema:"Older version from history"`
	Lines    bool  `json:"lines,omitempty" jsonschema:"Tag text lines as line#hash|"`
	pdfArgs
	xlsxArgs
	Raw bool `json:"raw,omitempty" jsonschema:"For programs: the bytes in Base64, also of a PDF or ZIP"`
}

// The most that one part has of a text, and of the start that tells its type.
const textPart, typeBytes = 512 << 10, 512

var readAsset = Define(Tool{
	Name:        "read_asset",
	Description: "Read an attachment: pictures as images; PDFs, sheets, DOCX/XLSX/PPTX, EPUB and IPYNB as text; text files as-is (in parts); ZIP as file list. Use read_canvas for canvases.",
	Activity:    "Reading an attachment…", Did: "Looked at", Needs: []Scope{Read},
}, func(c *Call, in assetArgs) (Fields, error) {
	if in.Revision == 0 && !in.Raw {
		// A program gets the bytes of a file that only has the name of a ZIP.
		if out, ok, err := c.contents(in.ID, "files", int(in.Offset)); ok && (err == nil || c.Limits.Raw == 0) {
			return out, err
		}
	}
	f, e, err := c.attachment(in)
	if err != nil {
		return nil, err
	}
	defer f.Close()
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
	isDoc := document.Supported(e.Path)
	// Extracted text of a PDF or compressed document can be longer than the file itself.
	if in.Offset < 0 || in.Offset > e.Size && ((mime != "application/pdf" && !isDoc) || in.Raw && c.Limits.Raw > 0) {
		return nil, problem("invalid_offset", "Pass nextOffset unchanged.")
	}
	if IsCanvas(e.Path) && c.Limits.Raw == 0 {
		return nil, problem("unsupported", "This is a canvas. Look at it with read_canvas.")
	}
	if sheet.Is(e.Path) && !in.Lines && !(in.Raw && c.Limits.Raw > 0) {
		if in.Page != 0 || in.Find != "" || len(in.Show) > 0 {
			return nil, problem("invalid_arguments", "Read a sheet with sheet and range, and look for something in it with grep.")
		}
		if e.Size > vault.MaxNoteBytes {
			return nil, problem("too_large", "This sheet is too large to read.")
		}
		data, err := io.ReadAll(io.NewSectionReader(f, 0, e.Size))
		if err != nil {
			return nil, err
		}
		return out, c.readSheet(e.Path, data, in.xlsxArgs, int(in.Offset), out)
	}
	if TextFile(e.Path, mime) {
		if in.Page != 0 || in.Find != "" || len(in.Show) > 0 || in.xlsxArgs.any() {
			return nil, problem("invalid_arguments", "Read plain text files without page, find, show, sheet, range or formulas.")
		}
		size := textPart
		if c.Limits.Read > 0 {
			size = c.Limits.Read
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
			if in.Lines {
				midLine := false
				if in.Offset > 0 {
					var prev [1]byte
					if n, _ := f.ReadAt(prev[:], in.Offset-1); n == 1 && prev[0] != '\n' {
						midLine = true
					}
				}
				if midLine {
					if nl := strings.IndexByte(text, '\n'); nl >= 0 && in.Offset+int64(nl+1) < e.Size {
						text = text[:nl+1]
					}
					out["text"] = text
					next(len(text))
					out["note"] = "This chunk continues a line longer than one read, so line anchors were omitted. Edit long lines with expectedText."
					return out, nil
				}
				// Keep each chunk aligned to whole lines so nextOffset starts on a full line.
				if in.Offset+int64(len(text)) < e.Size {
					if nl := strings.LastIndexByte(text, '\n'); nl >= 0 {
						text = text[:nl+1]
					} else {
						out["text"] = text
						next(len(text))
						out["note"] = "This line is longer than one read, so line anchors were omitted. Continue with offset (without lines: true) and edit it with expectedText."
						return out, nil
					}
				}
				if e.Size <= vault.MaxNoteBytes {
					// patch_note knows the lines of the whole file.
					whole := make([]byte, e.Size)
					if _, err := io.ReadFull(io.NewSectionReader(f, 0, e.Size), whole); err != nil {
						return nil, err
					}
					out["text"] = FormatAnchored(string(whole), int(in.Offset), int(in.Offset)+len(text))
				} else {
					startLine, err := lineNumberAt(f, in.Offset)
					if err != nil {
						return nil, err
					}
					out["text"] = tagLines(text, splitDocLines(text), startLine)
				}
				next(len(text))
				return out, nil
			}
			out["text"] = text
			next(len(text))
			return out, nil
		}
	}
	if mime == "application/pdf" && !(in.Raw && c.Limits.Raw > 0) {
		if in.xlsxArgs.any() {
			return nil, problem("invalid_arguments", "sheet, range and formulas only work for XLSX spreadsheets.")
		}
		if e.Size > pdf.MaxBytes {
			return nil, problemOfPDF(pdf.ErrTooLarge)
		}
		data := make([]byte, e.Size)
		if _, err := io.ReadFull(io.NewSectionReader(f, 0, e.Size), data); err != nil {
			return nil, err
		}
		file, err := readPDF(c.Context, c.PDFs, data)
		if err != nil {
			return nil, err
		}
		if len(in.Show) > 0 {
			out["pages"] = len(file.starts)
			return out, c.showPDF(e.Path, data, in.Show)
		}
		return out, file.part(c, in.pdfArgs, int(in.Offset), out)
	}
	if isDoc && !(in.Raw && c.Limits.Raw > 0) {
		format := document.FormatOf(e.Path)
		if in.xlsxArgs.any() && format != document.FormatXLSX {
			return nil, problem("invalid_arguments", "sheet, range and formulas only work for XLSX spreadsheets.")
		}
		if e.Size > document.MaxBytes {
			return nil, problemOfDoc(document.ErrTooLarge)
		}
		data := make([]byte, e.Size)
		if _, err := io.ReadFull(io.NewSectionReader(f, 0, e.Size), data); err != nil {
			return nil, err
		}
		var (
			doc docView
			err error
		)
		if format == document.FormatXLSX && in.xlsxArgs.any() {
			doc, err = readXLSXDocument(c.Context, data, in.xlsxArgs)
		} else {
			doc, err = readDocument(c.Context, e.Path, data)
		}
		if p, ok := AsProblem(err); ok && p.Code == "too_large" && format == document.FormatXLSX && (in.Sheet == "" || in.Range == "") {
			return nil, problem("too_large", "This spreadsheet is too large to read at once. Read a part of it with sheet and range.")
		}
		if err != nil {
			return nil, err
		}
		if err := doc.part(c, in.pdfArgs, int(in.Offset), out); err != nil {
			return nil, err
		}
		if out["nextOffset"] != nil && in.xlsxArgs.any() {
			// Without them, the offset would be one in the text of the whole workbook.
			out["note"] = "Send the same sheet, range and formulas with nextOffset."
		}
		return out, nil
	}
	if in.Page != 0 || in.Find != "" || len(in.Show) > 0 || in.xlsxArgs.any() {
		return nil, problem("invalid_arguments", "This is not a PDF or supported document. Read it without page, find, show, sheet, range or formulas.")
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

// attachment opens the file of a call to read_asset, which can also be one in a ZIP.
func (c *Call) attachment(in assetArgs) (vault.Content, vault.Entry, error) {
	isNote := problem("not_found", "This is a note. Use read.")
	if file, ok, err := c.unzipped(in.ID); err != nil {
		return nil, vault.Entry{}, err
	} else if ok {
		if file.entry.Kind != vault.KindAsset {
			return nil, vault.Entry{}, isNote
		}
		return file, file.entry, nil
	}
	e, err := c.file(in.ID)
	if err != nil {
		return nil, vault.Entry{}, err
	}
	if e.Kind != vault.KindAsset {
		return nil, vault.Entry{}, isNote
	}
	f, current, err := c.asset(e.ID, in.Revision)
	if err != nil {
		return nil, vault.Entry{}, err
	}
	if in.Revision != 0 {
		e = current
	}
	if current != e || in.Expected != 0 && in.Expected != e.Revision {
		f.Close()
		return nil, vault.Entry{}, problem("stale_revision", "The file changed. Read it from the start.")
	}
	return f, e, nil
}

// asset opens an attachment, or one of its versions.
func (c *Call) asset(id string, revision int64) (vault.Content, vault.Entry, error) {
	open, missing := c.Files.Asset, errNotFound
	if revision != 0 {
		open = func(id string) (vault.Content, vault.Entry, error) { return c.Files.AssetVersion(id, revision) }
		missing = problem("not_found", "There is no such version. See history.")
	}
	f, e, err := open(id)
	if _, ok := AsProblem(err); ok {
		return nil, vault.Entry{}, err
	}
	if err != nil {
		return nil, vault.Entry{}, missing
	}
	return f, e, nil
}

// look returns a picture that the model can see.
func (c *Call) look(f io.ReaderAt, e vault.Entry, mime string) (Media, bool) {
	if !IsPicture(mime) {
		return Media{}, false
	}
	if e.Size > c.Limits.Picture {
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
			// The line feed of this carriage return may be the next byte.
			return strings.TrimSuffix(last, "\r")
		}
	}
	return text
}

func validEnd(text string) bool {
	r, size := utf8.DecodeLastRuneInString(text)
	return r != utf8.RuneError || size > 1
}

// lineNumberAt returns the 1-based line number starting at byte offset in f.
func lineNumberAt(f io.ReaderAt, byteOffset int64) (int, error) {
	if byteOffset <= 0 {
		return 1, nil
	}
	line := 1
	buf := make([]byte, 32<<10)
	var pos int64
	for pos < byteOffset {
		n := int64(len(buf))
		if left := byteOffset - pos; left < n {
			n = left
		}
		got, err := f.ReadAt(buf[:n], pos)
		if got > 0 {
			line += bytes.Count(buf[:got], []byte{'\n'})
			pos += int64(got)
		}
		if err != nil {
			if err == io.EOF && pos >= byteOffset {
				break
			}
			return 0, err
		}
	}
	return line, nil
}

// TextFile tells whether a file is text, by its name and the type of its content.
func TextFile(name, mime string) bool {
	if strings.EqualFold(path.Ext(name), ".svg") {
		return true
	}
	return strings.HasPrefix(mime, "text/") && vault.TextPath(name)
}
