// Package document extracts structured Markdown text from office, e-book, and notebook
// formats (.docx, .xlsx, .pptx, .epub, .ipynb) using pure Go with strict archive and
// memory safety limits.
package document

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"
)

const (
	// MaxBytes is the largest document file read (64 MiB, matching internal/pdf).
	MaxBytes = 64 << 20

	// maxZipEntries caps the number of files in an OOXML/EPUB archive.
	maxZipEntries = 4096
	// maxEntryBytes caps a single decompressed entry read from an archive.
	maxEntryBytes = 32 << 20
	// maxUnpackedBytes caps cumulative decompressed bytes read from one archive.
	maxUnpackedBytes = 64 << 20
	// textLimit caps extracted UTF-8 Markdown text per document.
	textLimit = 16 << 20
	// shelfBytes caps memory retained in a Reader's LRU cache.
	shelfBytes = 32 << 20
	// maxXMLDepth guards against pathologically nested XML elements.
	maxXMLDepth = 128
)

// Format identifies a supported structured document format.
type Format string

const (
	FormatDOCX  Format = "docx"
	FormatXLSX  Format = "xlsx"
	FormatPPTX  Format = "pptx"
	FormatEPUB  Format = "epub"
	FormatIPYNB Format = "ipynb"
)

// Formats are all that this package reads. Each is also the ending of its files. The browser
// has the same list: documentPath in web/src/vault/fileTypes.ts.
var Formats = []Format{FormatDOCX, FormatXLSX, FormatPPTX, FormatEPUB, FormatIPYNB}

var (
	// ErrUnsupported is a file whose extension/format is not handled by this package.
	ErrUnsupported = errors.New("unsupported document format")
	// ErrLocked is a password-protected, DRM-encrypted, or legacy encrypted file.
	ErrLocked = errors.New("the document needs a password")
	// ErrBroken is a file that is damaged or does not match its format.
	ErrBroken = errors.New("the document is damaged")
	// ErrTooLarge is a file or archive that exceeds size or decompression limits.
	ErrTooLarge = errors.New("the document is too large")
	// ErrNoSheet is a requested worksheet name or index that does not exist.
	ErrNoSheet = errors.New("the spreadsheet has no such sheet")
	// ErrBadRange is a malformed A1 cell range.
	ErrBadRange = errors.New("invalid cell range")
)

// FormatOf returns the document Format for a file name or path, or "" if unsupported.
func FormatOf(name string) Format {
	if ending := Format(strings.TrimPrefix(strings.ToLower(path.Ext(name)), ".")); slices.Contains(Formats, ending) {
		return ending
	}
	return ""
}

// Supported reports whether a file path names a supported structured document format.
func Supported(name string) bool { return FormatOf(name) != "" }

// FormatOfMIME returns the document Format for an explicit MIME media type, or "".
func FormatOfMIME(mediaType string) Format {
	switch strings.ToLower(strings.TrimSpace(mediaType)) {
	case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
		return FormatDOCX
	case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
		return FormatXLSX
	case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
		return FormatPPTX
	case "application/epub+zip":
		return FormatEPUB
	case "application/x-ipynb+json":
		return FormatIPYNB
	default:
		return ""
	}
}

// Section is one logical division of a document (slide, chapter, sheet, cell, or body).
type Section struct {
	Label string // e.g. "Slide 1", "Chapter 1", "Sheet 1: Sales", "Cell 1 — code (python)"
	Name  string // optional title or sheet name
	Text  string // Markdown body without the [Label] header
}

// Document is the extracted content of a structured file.
type Document struct {
	Format   Format
	Title    string
	Unit     string // "slide", "chapter", "sheet", "cell", or "" for continuous prose (DOCX)
	Sections []Section
	Sheets   []string // ordered sheet names for XLSX
}

// Joined renders the full document text and the byte start offset of each section.
func (d Document) Joined() (text string, starts []int) {
	if len(d.Sections) == 0 {
		return "", nil
	}
	if d.Unit == "" && len(d.Sections) == 1 && d.Sections[0].Label == "" {
		return strings.TrimSpace(d.Sections[0].Text), []int{0}
	}
	var b strings.Builder
	starts = make([]int, 0, len(d.Sections))
	for _, s := range d.Sections {
		starts = append(starts, b.Len())
		if s.Label != "" {
			fmt.Fprintf(&b, "[%s]\n", s.Label)
		}
		if s.Text != "" {
			b.WriteString(s.Text)
		} else {
			b.WriteString("(Empty)")
		}
		b.WriteString("\n\n")
	}
	return strings.TrimSpace(b.String()), starts
}

func (d Document) size() int {
	n := len(d.Title) + len(d.Format) + len(d.Unit) + 64
	for _, s := range d.Sections {
		n += len(s.Label) + len(s.Name) + len(s.Text) + 48
	}
	for _, sh := range d.Sheets {
		n += len(sh) + 16
	}
	return n
}

// XLSXOptions controls optional filtering when reading a spreadsheet.
type XLSXOptions struct {
	Sheet    string // sheet name (case/NFC insensitive) or 1-based index
	Range    string // A1 range, e.g. "A1:F50" or "Sheet2!A1:F50"
	Formulas bool   // include cell formulas beside cached values
}

type cacheKey struct {
	format Format
	hash   [32]byte
}

// Reader extracts documents and retains a bounded SHA-256 LRU cache in memory.
type Reader struct {
	mu    sync.Mutex
	docs  map[cacheKey]Document
	order []cacheKey // oldest first
	size  int
}

// NewReader creates a Reader with an empty in-memory cache.
func NewReader() *Reader {
	return &Reader{docs: make(map[cacheKey]Document)}
}

var defaultReader = NewReader()

// Read extracts a Document using the package-level cached Reader.
func Read(ctx context.Context, name string, data []byte) (Document, error) {
	return defaultReader.Read(ctx, name, data)
}

// ReadFormat extracts a Document of an explicit format using the package-level cached Reader.
func ReadFormat(ctx context.Context, format Format, data []byte) (Document, error) {
	return defaultReader.ReadFormat(ctx, format, data)
}

// ReadXLSX reads an XLSX file with optional sheet, range, and formula options.
func ReadXLSX(ctx context.Context, data []byte, opts XLSXOptions) (Document, error) {
	if opts == (XLSXOptions{}) {
		return defaultReader.ReadFormat(ctx, FormatXLSX, data)
	}
	if len(data) > MaxBytes {
		return Document{}, ErrTooLarge
	}
	return parseXLSX(ctx, data, opts)
}

// ExtractText extracts clean Markdown text from any supported document format.
// Suitable as a single hook for full-text vault indexing.
func ExtractText(ctx context.Context, name string, data []byte) (string, error) {
	doc, err := defaultReader.Read(ctx, name, data)
	if err != nil {
		return "", err
	}
	text, _ := doc.Joined()
	return text, nil
}

// ExtractSections extracts the title and per-section text for vault and semantic indexing.
func ExtractSections(ctx context.Context, name string, data []byte) (string, []string, error) {
	doc, err := defaultReader.Read(ctx, name, data)
	if err != nil {
		return "", nil, err
	}
	var sections []string
	if doc.Unit == "" && len(doc.Sections) == 1 {
		sections = splitDOCXSections(doc.Sections[0].Text)
	} else {
		sections = make([]string, 0, len(doc.Sections))
		for _, s := range doc.Sections {
			body := strings.TrimSpace(s.Text)
			if body == "" {
				continue
			}
			if s.Label != "" {
				sections = append(sections, "["+s.Label+"]\n"+body)
			} else {
				sections = append(sections, body)
			}
		}
	}
	return doc.Title, sections, nil
}

// Validate checks that data is a valid, readable document of the given format.
func Validate(ctx context.Context, format Format, data []byte) error {
	_, err := defaultReader.ReadFormat(ctx, format, data)
	return err
}

// Read extracts a Document inferred from name's extension.
func (r *Reader) Read(ctx context.Context, name string, data []byte) (Document, error) {
	format := FormatOf(name)
	if format == "" {
		return Document{}, ErrUnsupported
	}
	return r.ReadFormat(ctx, format, data)
}

// ReadFormat extracts a Document of the given Format, using the bounded SHA-256 cache.
func (r *Reader) ReadFormat(ctx context.Context, format Format, data []byte) (Document, error) {
	if format == "" {
		return Document{}, ErrUnsupported
	}
	if len(data) > MaxBytes {
		return Document{}, ErrTooLarge
	}
	if err := ctx.Err(); err != nil {
		return Document{}, err
	}
	key := cacheKey{format: format, hash: sha256.Sum256(data)}
	r.mu.Lock()
	if doc, ok := r.docs[key]; ok {
		r.mu.Unlock()
		return doc, nil
	}
	r.mu.Unlock()

	var (
		doc Document
		err error
	)
	switch format {
	case FormatDOCX:
		doc, err = parseDOCX(ctx, data)
	case FormatXLSX:
		doc, err = parseXLSX(ctx, data, XLSXOptions{})
	case FormatPPTX:
		doc, err = parsePPTX(ctx, data)
	case FormatEPUB:
		doc, err = parseEPUB(ctx, data)
	case FormatIPYNB:
		doc, err = parseIPYNB(ctx, data)
	default:
		return Document{}, ErrUnsupported
	}
	if err != nil {
		return Document{}, err
	}
	r.keep(key, doc)
	return doc, nil
}

func (r *Reader) keep(key cacheKey, doc Document) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.docs[key]; ok {
		return
	}
	r.docs[key] = doc
	r.order = append(r.order, key)
	r.size += doc.size()
	for r.size > shelfBytes && len(r.order) > 1 {
		oldest := r.order[0]
		r.order = slices.Delete(r.order, 0, 1)
		r.size -= r.docs[oldest].size()
		delete(r.docs, oldest)
	}
}

var (
	trailingSpaces = regexp.MustCompile(`[ \t]+\n`)
	manyBlankLines = regexp.MustCompile(`\n{3,}`)
)

// tidyText normalizes line endings, removes control characters and invalid UTF-8, and
// collapses excessive blank lines.
func tidyText(s string) string {
	s = strings.ReplaceAll(strings.ToValidUTF8(s, ""), "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.Map(func(r rune) rune {
		if r < ' ' && r != '\n' && r != '\t' || r == '\ufffe' || r == '\u00ad' {
			return -1
		}
		return r
	}, s)
	s = trailingSpaces.ReplaceAllString(s, "\n")
	s = manyBlankLines.ReplaceAllString(s, "\n\n")
	return strings.TrimSpace(s)
}

func cleanTitle(s string) string {
	s = strings.Join(strings.Fields(strings.ToValidUTF8(s, "")), " ")
	if len(s) > 300 {
		// Trim cleanly on UTF-8 rune boundary.
		n := 0
		for i := range s {
			if i > 300 {
				break
			}
			n = i
		}
		s = strings.TrimSpace(s[:n])
	}
	return s
}

func widestRow(rows [][]string) (cols int) {
	for _, r := range rows {
		cols = max(cols, len(r))
	}
	return cols
}

// tableMarks is about how much formatMarkdownTable adds to the text of the cells. Every row
// gets as many cells as the widest one, so a small file can ask for far more than it has.
func tableMarks(rows [][]string) int { return 3 * (len(rows) + 1) * widestRow(rows) }

// formatMarkdownTable formats rows as a GFM Markdown table.
func formatMarkdownTable(rows [][]string) string {
	cols := widestRow(rows)
	if cols == 0 {
		return ""
	}
	var b strings.Builder
	writeRow := func(r []string) {
		b.WriteByte('|')
		for i := range cols {
			cell := ""
			if i < len(r) {
				cell = escapeTableCell(r[i])
			}
			b.WriteByte(' ')
			b.WriteString(cell)
			b.WriteString(" |")
		}
		b.WriteByte('\n')
	}
	writeRow(rows[0])
	b.WriteByte('|')
	for range cols {
		b.WriteString(" --- |")
	}
	b.WriteByte('\n')
	for _, r := range rows[1:] {
		writeRow(r)
	}
	return strings.TrimSuffix(b.String(), "\n")
}

func escapeTableCell(s string) string {
	s = strings.ReplaceAll(strings.ToValidUTF8(s, ""), "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	lines := strings.Split(s, "\n")
	cleaned := make([]string, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line != "" {
			cleaned = append(cleaned, line)
		}
	}
	s = strings.Join(cleaned, "<br>")
	s = strings.ReplaceAll(s, "|", `\|`)
	return s
}

// splitDOCXSections splits a continuous Markdown document along heading lines for
// per-section vault search and semantic chunking.
func splitDOCXSections(text string) []string {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	var out []string
	var cur strings.Builder
	flush := func() {
		if s := strings.TrimSpace(cur.String()); s != "" {
			out = append(out, s)
		}
		cur.Reset()
	}
	for line := range strings.SplitAfterSeq(text, "\n") {
		trimmed := strings.TrimLeft(line, " \t")
		if strings.HasPrefix(trimmed, "#") && cur.Len() > 0 {
			hashes := 0
			for hashes < len(trimmed) && hashes < 6 && trimmed[hashes] == '#' {
				hashes++
			}
			if hashes > 0 && hashes < len(trimmed) && (trimmed[hashes] == ' ' || trimmed[hashes] == '\t') {
				flush()
			}
		}
		cur.WriteString(line)
	}
	flush()
	return out
}
