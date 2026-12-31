package document

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

const (
	// maxNotebookOutputBytes caps any single noisy stdout/traceback output in a cell.
	maxNotebookOutputBytes = 32 << 10
	// maxNotebookCells guards against degenerate notebooks with tens of thousands of cells.
	maxNotebookCells = 10_000
)

type ipynbFile struct {
	NBFormat   int               `json:"nbformat"`
	Metadata   ipynbMetadata     `json:"metadata"`
	Cells      atMost[ipynbCell] `json:"cells"`
	Worksheets atMost[struct {
		Cells atMost[ipynbCell] `json:"cells"`
	}] `json:"worksheets"` // nbformat v3 fallback
}

// atMost is a list with up to maxNotebookCells parts. A notebook of 64 MiB can have 20
// million times {}, which would take gigabytes before anybody could count them.
type atMost[T any] []T

func (l *atMost[T]) UnmarshalJSONFrom(in *jsontext.Decoder) error {
	if in.PeekKind() != '[' {
		return json.UnmarshalDecode(in, (*[]T)(l))
	}
	if _, err := in.ReadToken(); err != nil {
		return err
	}
	for in.PeekKind() != ']' {
		if len(*l) == maxNotebookCells {
			return ErrTooLarge
		}
		var part T
		if err := json.UnmarshalDecode(in, &part); err != nil {
			return err
		}
		*l = append(*l, part)
	}
	_, err := in.ReadToken()
	return err
}

type ipynbMetadata struct {
	Title      string `json:"title"`
	Kernelspec struct {
		Language    string `json:"language"`
		DisplayName string `json:"display_name"`
	} `json:"kernelspec"`
	LanguageInfo struct {
		Name string `json:"name"`
	} `json:"language_info"`
}

type ipynbCell struct {
	CellType       string                    `json:"cell_type"`
	ExecutionCount *int                      `json:"execution_count"`
	Source         jsontext.Value            `json:"source"`
	Input          jsontext.Value            `json:"input"`   // nbformat v3 code cell field
	Outputs        jsontext.Value            `json:"outputs"` // read with the cell
	Attachments    map[string]jsontext.Value `json:"attachments"`
}

type ipynbOutput struct {
	OutputType string                    `json:"output_type"`
	Name       string                    `json:"name"`
	Text       jsontext.Value            `json:"text"`
	Data       map[string]jsontext.Value `json:"data"`
	EName      string                    `json:"ename"`
	EValue     string                    `json:"evalue"`
	Traceback  []string                  `json:"traceback"`
	// nbformat v3 legacy fields
	PNG  jsontext.Value `json:"png"`
	JPEG jsontext.Value `json:"jpeg"`
	SVG  jsontext.Value `json:"svg"`
}

var (
	ansiEscape = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)
	safeLang   = regexp.MustCompile(`[^a-zA-Z0-9_+#.-]+`)
)

func parseIPYNB(ctx context.Context, data []byte) (Document, error) {
	if len(data) > MaxBytes {
		return Document{}, ErrTooLarge
	}
	var nb ipynbFile
	if err := json.Unmarshal(data, &nb); err != nil {
		return Document{}, notebookError(err)
	}
	cells := nb.Cells
	if len(cells) == 0 && len(nb.Worksheets) > 0 {
		for _, ws := range nb.Worksheets {
			cells = append(cells, ws.Cells...)
		}
	}
	if nb.NBFormat == 0 && len(cells) == 0 {
		return Document{}, ErrBroken
	}
	if len(cells) > maxNotebookCells {
		return Document{}, ErrTooLarge
	}

	lang := strings.ToLower(strings.TrimSpace(nb.Metadata.Kernelspec.Language))
	if lang == "" {
		lang = strings.ToLower(strings.TrimSpace(nb.Metadata.LanguageInfo.Name))
	}
	lang = safeLang.ReplaceAllString(lang, "")

	doc := Document{
		Format: FormatIPYNB,
		Title:  cleanTitle(nb.Metadata.Title),
		Unit:   "cell",
	}

	totalBytes := 0
	for i, cell := range cells {
		if i%64 == 0 {
			if err := ctx.Err(); err != nil {
				return Document{}, err
			}
		}
		kind := strings.ToLower(strings.TrimSpace(cell.CellType))
		if kind == "" {
			kind = "raw"
		}
		if kind == "heading" {
			kind = "markdown"
		}
		src := decodeJupyterText(cell.Source)
		if src == "" && len(cell.Input) > 0 {
			src = decodeJupyterText(cell.Input)
		}
		src = strings.TrimRight(tidyTextPreserveIndent(src), "\n")

		var label string
		var body strings.Builder
		switch kind {
		case "markdown":
			label = fmt.Sprintf("Cell %d — markdown", i+1)
			body.WriteString(strings.TrimSpace(src))
			if doc.Title == "" {
				if h1 := firstHeading(src); h1 != "" {
					doc.Title = cleanTitle(h1)
				}
			}
			if len(cell.Attachments) > 0 {
				names := make([]string, 0, len(cell.Attachments))
				for name := range cell.Attachments {
					names = append(names, name)
				}
				slices.Sort(names)
				if body.Len() > 0 {
					body.WriteString("\n\n")
				}
				fmt.Fprintf(&body, "[Attached images omitted: %s]", strings.Join(names, ", "))
			}
		case "code":
			if lang != "" {
				label = fmt.Sprintf("Cell %d — code (%s)", i+1, lang)
			} else {
				label = fmt.Sprintf("Cell %d — code", i+1)
			}
			fence := fenceFor(src)
			body.WriteString(fence)
			body.WriteString(lang)
			body.WriteByte('\n')
			body.WriteString(src)
			body.WriteByte('\n')
			body.WriteString(fence)

			var outputs atMost[ipynbOutput]
			if len(cell.Outputs) > 0 {
				if err := json.Unmarshal(cell.Outputs, &outputs); err != nil {
					return Document{}, notebookError(err)
				}
			}
			if rendered := renderCellOutputs(outputs); rendered != "" {
				body.WriteString("\n\n")
				body.WriteString(rendered)
			}
		default:
			label = fmt.Sprintf("Cell %d — %s", i+1, kind)
			body.WriteString(strings.TrimSpace(src))
		}

		text := strings.TrimSpace(body.String())
		totalBytes += len(label) + len(text) + 16
		if totalBytes > textLimit {
			return Document{}, ErrTooLarge
		}
		doc.Sections = append(doc.Sections, Section{
			Label: label,
			Text:  text,
		})
	}
	return doc, nil
}

func notebookError(err error) error {
	if errors.Is(err, ErrTooLarge) {
		return ErrTooLarge
	}
	return ErrBroken
}

func renderCellOutputs(outputs []ipynbOutput) string {
	var parts []string
	for _, out := range outputs {
		switch out.OutputType {
		case "stream":
			txt := stripANSI(decodeJupyterText(out.Text))
			txt = clipOutput(tidyTextPreserveIndent(txt), maxNotebookOutputBytes)
			if txt == "" {
				continue
			}
			heading := "Output:"
			if out.Name != "" && out.Name != "stdout" {
				heading = fmt.Sprintf("Output (%s):", out.Name)
			}
			fence := fenceFor(txt)
			parts = append(parts, heading+"\n"+fence+"\n"+txt+"\n"+fence)

		case "execute_result", "display_data", "pyout", "display":
			var block []string
			var media []string
			if len(out.PNG) > 0 {
				media = append(media, "image/png")
			}
			if len(out.JPEG) > 0 {
				media = append(media, "image/jpeg")
			}
			if len(out.SVG) > 0 {
				media = append(media, "image/svg+xml")
			}
			var keys []string
			for k := range out.Data {
				keys = append(keys, k)
			}
			slices.Sort(keys)
			for _, k := range keys {
				if isOmittedOutputMIME(k) {
					media = append(media, k)
				}
			}
			if raw, ok := out.Data["text/markdown"]; ok {
				if md := clipOutput(tidyText(stripANSI(decodeJupyterText(raw))), maxNotebookOutputBytes); md != "" {
					block = append(block, "Output:\n"+md)
				}
			} else if raw, ok := out.Data["text/plain"]; ok {
				if txt := clipOutput(tidyTextPreserveIndent(stripANSI(decodeJupyterText(raw))), maxNotebookOutputBytes); txt != "" {
					fence := fenceFor(txt)
					block = append(block, "Output:\n"+fence+"\n"+txt+"\n"+fence)
				}
			} else if raw, ok := out.Data["text/html"]; ok {
				if htmlStr := decodeJupyterText(raw); len(htmlStr) <= maxEntryBytes {
					if _, md, err := convertHTML([]byte(htmlStr)); err == nil && md != "" {
						block = append(block, "Output:\n"+clipOutput(md, maxNotebookOutputBytes))
					}
				}
			} else if len(out.Text) > 0 {
				if txt := clipOutput(tidyTextPreserveIndent(stripANSI(decodeJupyterText(out.Text))), maxNotebookOutputBytes); txt != "" {
					fence := fenceFor(txt)
					block = append(block, "Output:\n"+fence+"\n"+txt+"\n"+fence)
				}
			}
			if len(media) > 0 {
				slices.Sort(media)
				media = slices.Compact(media)
				block = append(block, fmt.Sprintf("[Attached output: %s]", strings.Join(media, ", ")))
			}
			if len(block) > 0 {
				parts = append(parts, strings.Join(block, "\n"))
			}

		case "error", "pyerr":
			var lines []string
			if out.EName != "" || out.EValue != "" {
				lines = append(lines, strings.TrimSpace(stripANSI(out.EName+": "+out.EValue)))
			}
			for _, tb := range out.Traceback {
				if clean := stripANSI(tb); clean != "" {
					lines = append(lines, clean)
				}
			}
			if txt := clipOutput(tidyTextPreserveIndent(strings.Join(lines, "\n")), maxNotebookOutputBytes); txt != "" {
				fence := fenceFor(txt)
				parts = append(parts, "Error:\n"+fence+"\n"+txt+"\n"+fence)
			}
		}
	}
	return strings.Join(parts, "\n\n")
}

func isOmittedOutputMIME(mimeType string) bool {
	m := strings.ToLower(strings.TrimSpace(mimeType))
	switch {
	case strings.HasPrefix(m, "image/"),
		strings.HasPrefix(m, "audio/"),
		strings.HasPrefix(m, "video/"),
		m == "application/pdf",
		strings.HasPrefix(m, "application/vnd.plotly"),
		strings.HasPrefix(m, "application/vnd.vegalite"),
		strings.HasPrefix(m, "application/vnd.jupyter.widget"):
		return true
	default:
		return false
	}
}

// decodeJupyterText decodes a Jupyter text field, which may be a JSON string or []string.
func decodeJupyterText(raw jsontext.Value) string {
	if len(raw) == 0 {
		return ""
	}
	var single string
	if json.Unmarshal(raw, &single) == nil {
		return single
	}
	var lines []string
	if json.Unmarshal(raw, &lines) == nil {
		return strings.Join(lines, "")
	}
	return ""
}

func stripANSI(s string) string {
	return ansiEscape.ReplaceAllString(s, "")
}

func tidyTextPreserveIndent(s string) string {
	s = strings.ReplaceAll(strings.ToValidUTF8(s, ""), "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	s = strings.Map(func(r rune) rune {
		if r < ' ' && r != '\n' && r != '\t' || r == '\ufffe' {
			return -1
		}
		return r
	}, s)
	return strings.TrimRight(s, "\n")
}

func clipOutput(s string, limit int) string {
	s = strings.TrimSpace(s)
	if len(s) <= limit {
		return s
	}
	cut := limit
	for cut > 0 && cut < len(s) && (s[cut]&0xC0) == 0x80 {
		cut--
	}
	return strings.TrimSpace(s[:cut]) + "\n… (output truncated)"
}

// fenceFor returns a backtick fence longer than any run of backticks in s.
func fenceFor(s string) string {
	longest, cur := 0, 0
	for i := range len(s) {
		if s[i] == '`' {
			cur++
			if cur > longest {
				longest = cur
			}
		} else {
			cur = 0
		}
	}
	return strings.Repeat("`", max(3, longest+1))
}

func firstHeading(md string) string {
	for line := range strings.SplitSeq(md, "\n") {
		line = strings.TrimSpace(line)
		if title, ok := strings.CutPrefix(line, "# "); ok {
			return strings.TrimSpace(title)
		}
	}
	return ""
}
