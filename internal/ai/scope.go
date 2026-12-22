package ai

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/links"
	"folio/internal/merge"
	"folio/internal/vault"
)

const (
	maxNoteBytes    = 4 << 20
	wholeScopeBytes = 24 << 10
	discussionBytes = 8192
)

type documents interface {
	Tree() ([]vault.Entry, int64)
	SearchContext(context.Context, string, string) []vault.Hit
	Lookup(string) (vault.Entry, bool)
	Read(string) (vault.Document, error)
	Tags() []vault.Tag
	Tagged(string) []vault.Hit
	Relocate(text, from, to string) string
	Asset(string) (*os.File, vault.Entry, error)
}

type selection struct {
	From  *int   `json:"from"`
	To    int    `json:"to"`
	Quote string `json:"quote"`
}

// A passage number is local to one prompt. Offsets count UTF-16 units in
// the submitted Markdown, so repeated words can be edited independently.
type passage struct {
	ID    int    `json:"id"`
	From  int    `json:"from"`
	To    int    `json:"to"`
	Quote string `json:"quote"`
}

type request struct {
	ID              string     `json:"requestId"`
	DocumentID      string     `json:"documentId"`
	BaseRevision    int64      `json:"baseRevision"`
	Hash            string     `json:"hash"`
	Text            *string    `json:"text"`
	Model           string     `json:"model,omitempty"`
	ReasoningEffort string     `json:"reasoningEffort,omitempty"`
	Prompt          string     `json:"prompt"`
	Theme           string     `json:"theme,omitempty"`
	Now             string     `json:"now,omitempty"`
	Passages        []passage  `json:"passages,omitempty"`
	Selection       *selection `json:"selection"`
	AutoIDs         []string   `json:"autoIds,omitempty"`
	LinkIDs         []string   `json:"linkIds,omitempty"`
	ContextIDs      []string   `json:"contextIds"`
	ThreadID        string     `json:"threadId"`
	ConversationID  string     `json:"conversationId"`
}

type region struct {
	ID   string `json:"regionId"`
	Text string `json:"text"`
	from int
}

type exchange struct {
	Author string `json:"author"`
	Text   string `json:"text"`
}

type fileLink struct {
	Image    string `json:"image,omitempty"`
	OnDemand bool   `json:"onDemand,omitempty"`
	Path     string `json:"path"`
	Bytes    int64  `json:"bytes"`
	Markdown string `json:"markdown"`
	LinkOnly bool   `json:"linkOnly"`
}

type input struct {
	Files       []fileLink `json:"files,omitempty"`
	Instruction string     `json:"instruction"`
	Now         string     `json:"now"`
	Document    string     `json:"document"`
	Page        string     `json:"page,omitempty"`
	History     []exchange `json:"discussion,omitempty"`
	ReadOnly    []fragment `json:"readOnly,omitempty"`
	Images      []string   `json:"imageNames,omitempty"`
	PDFs        []string   `json:"pdfNames,omitempty"`
	Selection   bool       `json:"selection,omitempty"`
	Before      string     `json:"readOnlyBefore,omitempty"`
	After       string     `json:"readOnlyAfter,omitempty"`
	Lines       int        `json:"lines,omitempty"`
	Bytes       int        `json:"bytes,omitempty"`
	Passages    []*region  `json:"passages,omitempty"`
	Editable    *region    `json:"editable,omitempty"`
	Omissions   []string   `json:"omissions,omitempty"`
}

func describeFile(from string, entry vault.Entry) fileLink {
	f := fileLink{Path: entry.Path, Bytes: entry.Size, Markdown: links.Markdown(from, entry.Path)}
	switch strings.ToLower(path.Ext(entry.Path)) {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".svg":
		f.Image = "!" + f.Markdown
	}
	return f
}

type work struct {
	docs       documents
	web        webAccess
	ctx        context.Context
	progress   func(string)
	foreign    map[string]noteRegion
	lookups    int
	available  map[string]vault.Entry
	load       func(vault.Entry) error
	mediaBytes int
	request
	now           time.Time // on the owner's clock
	in            input
	scope         string
	regions       map[string]*region
	media         []any // Chat Completions image_url and file parts in attachment order
	callsLeft     int
	threads       []vault.Thread // page snapshot, never sent without a comment tool call
	toolHistory   []message
	toolBytes     int
	snapshotCalls int
}

var (
	errSnapshot = errors.New("The editor snapshot or selection no longer matches. Sync and send again.")
	errRequest  = errors.New("Invalid AI request, document, or scope.")
	errContext  = errors.New("Choose up to six distinct live files. This attachment may be unavailable or too large to read.")
)

func (s *Service) prepare(q request) (*work, error) {
	if !vault.ValidID(q.DocumentID) || q.Text == nil || len(*q.Text) > maxNoteBytes || strings.ContainsRune(*q.Text, 0) ||
		strings.TrimSpace(q.Prompt) == "" || len(q.ContextIDs)+len(q.LinkIDs)+len(q.AutoIDs) > 6 || q.Theme != "" && q.Theme != "light" && q.Theme != "dark" {
		return nil, errRequest
	}
	cfg := s.Config()
	if q.Model == "" {
		q.Model = cfg.Model
	}
	if q.Model == cfg.Model && q.ReasoningEffort == "" {
		q.ReasoningEffort = cfg.DefaultEffort
	}
	levels, allowed := cfg.Models[q.Model]
	if !allowed || q.ReasoningEffort != "" && !slices.Contains(levels, q.ReasoningEffort) {
		return nil, errors.New("Choose an available AI model and thinking level.")
	}
	if q.ThreadID != "" {
		if !vault.ValidID(q.ThreadID) || q.Selection == nil || q.ConversationID != "" {
			return nil, errRequest
		}
	} else if q.ConversationID == "" {
		q.ConversationID = q.ID
	} else if !vault.ValidID(q.ConversationID) {
		return nil, errRequest
	}
	now := time.Now()
	if q.Now != "" {
		var err error
		if now, err = time.Parse(time.RFC3339, q.Now); err != nil {
			return nil, errRequest
		}
	}
	text := *q.Text
	h := sha256.Sum256([]byte(text))
	if q.Hash != hex.EncodeToString(h[:]) {
		return nil, errSnapshot
	}
	doc, err := s.docs.Read(q.DocumentID)
	if err != nil || doc.Kind != "note" || doc.Deleted {
		return nil, errRequest
	}
	if q.BaseRevision < 1 || q.BaseRevision > doc.Revision {
		return nil, errSnapshot
	}
	w := &work{
		docs: s.docs, web: s.web, foreign: make(map[string]noteRegion),
		request: q, now: now, scope: text, callsLeft: s.maxCalls,
		in: input{Instruction: q.Prompt, Now: now.Format("Monday, " + time.RFC3339), Document: doc.Path},
	}
	if q.ThreadID == "" {
		w.threads = doc.Threads
		w.in.Page = "/n/" + q.DocumentID
	}
	if len(q.Passages) > 0 {
		if q.Selection != nil || q.ThreadID != "" || len(q.Passages) > 16 {
			return nil, errRequest
		}
		if len(q.Passages) == 1 {
			// Keep the existing selection window and long-selection tools.
			p := q.Passages[0]
			if p.ID < 1 {
				return nil, errRequest
			}
			w.Selection = &selection{From: &p.From, To: p.To, Quote: p.Quote}
		}
	}
	if sel := w.Selection; sel != nil {
		if sel.From == nil || *sel.From < 0 || sel.To <= *sel.From {
			return nil, errSnapshot
		}
		quote, err := merge.Slice(text, *sel.From, sel.To)
		if err != nil || quote != sel.Quote || quote == "" {
			return nil, errSnapshot
		}
		prefix, err := merge.Slice(text, 0, *sel.From)
		if err != nil {
			return nil, errSnapshot
		}
		w.scope, w.in.Selection = quote, true
		w.in.Before, w.in.After = right(prefix, 512), left(text[len(prefix)+len(quote):], 512)
		if q.ThreadID != "" {
			thread, ok := threadFor(doc, q.ThreadID, text, *sel.From, sel.To, quote)
			if !ok {
				return nil, errSnapshot
			}
			messages := thread.Messages
			if n := len(messages); n > 0 && messages[n-1].Author != "ai" && messages[n-1].Text == q.Prompt {
				messages = messages[:n-1]
			}
			w.discussion(messages)
		}
	}
	seen := map[string]bool{q.DocumentID: true}
	// Capture attachment metadata before reads. A changed or replaced file
	// must be looked up again in a fresh request.
	w.available = make(map[string]vault.Entry)
	w.load = func(entry vault.Entry) error {
		if now, ok := s.docs.Lookup(entry.ID); !ok || now != entry {
			return errSnapshot
		}
		budget := (12 << 10) / max(1, len(q.ContextIDs)+len(q.AutoIDs))
		if !seen[entry.ID] {
			budget = 2048
		}
		switch entry.Kind {
		case "note":
			other, err := s.docs.Read(entry.ID)
			if err != nil || other.Entry != entry {
				return errSnapshot
			}
			w.include(entry.Path, other.Text, budget)
		case "asset":
			data, err := s.attachment(entry)
			if err != nil {
				return err
			}
			mime := http.DetectContentType(data)
			if (mime == "application/pdf") != strings.EqualFold(path.Ext(entry.Path), ".pdf") {
				return errContext
			}
			switch mime {
			case "image/png", "image/jpeg", "image/gif", "image/webp":
				w.media = append(w.media, map[string]any{
					"type": "image_url", "image_url": map[string]string{"url": dataURL(mime, data)},
				})
				w.in.Images = append(w.in.Images, entry.Path)
			case "application/pdf":
				w.media = append(w.media, map[string]any{
					"type": "file", "file": map[string]string{
						"filename":  path.Base(entry.Path),
						"file_data": dataURL(mime, data),
					},
				})
				w.in.PDFs = append(w.in.PDFs, entry.Path)
			default:
				if !textFile(entry.Path) || (!strings.HasPrefix(mime, "text/") && !strings.EqualFold(path.Ext(entry.Path), ".svg")) || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
					return errContext
				}
				w.include(entry.Path, string(data), budget)
				return nil
			}
			w.mediaBytes += len(data)
		default:
			return errContext
		}
		return nil
	}
	for _, id := range slices.Concat(q.LinkIDs, q.AutoIDs, q.ContextIDs) {
		entry, ok := s.docs.Lookup(id)
		if !ok || seen[id] || entry.Deleted || entry.Kind == "folder" {
			return nil, errContext
		}
		seen[id] = true
		f := describeFile(doc.Path, entry)
		switch {
		case slices.Contains(q.LinkIDs, id):
			f.LinkOnly = true
		case slices.Contains(q.AutoIDs, id):
			f.OnDemand = true
			w.available[entry.Path] = entry
		default:
			if err := w.load(entry); err != nil {
				return nil, err
			}
		}
		w.in.Files = append(w.in.Files, f)
	}
	if w.mediaBytes > 0 {
		w.callsLeft = min(w.callsLeft, (16<<20)/w.mediaBytes)
	}
	w.regions = make(map[string]*region)
	if len(q.Passages) > 1 {
		total := 0
		for _, p := range q.Passages {
			label := fmt.Sprintf("@selection:%d", p.ID)
			if p.ID < 1 || w.regions[label] != nil {
				return nil, errRequest
			}
			quote, err := merge.Slice(text, p.From, p.To)
			if err != nil || quote == "" || quote != p.Quote {
				return nil, errSnapshot
			}
			total += len(quote)
			if total > wholeScopeBytes {
				return nil, errors.New("Select shorter passages or send one long selection at a time.")
			}
			r := &region{ID: label, Text: quote, from: p.From}
			w.in.Passages = append(w.in.Passages, r)
			w.regions[label] = r
		}
		w.in.Selection = true
		w.scope = ""
	} else if len(w.scope) <= wholeScopeBytes {
		w.in.Editable = w.expose(w.scope, 0)
	} else {
		w.in.Bytes = len(w.scope)
		w.in.Lines = 1 + strings.Count(strings.TrimSuffix(w.scope, "\n"), "\n")
	}
	return w, nil
}

// Only exact slices supplied to the provider become edit targets. Keep their
// absolute offsets server-side, even when the provider reads overlapping ranges.
func (w *work) expose(text string, start int) *region {
	from := units(w.scope[:start])
	if w.Selection != nil {
		from += *w.Selection.From
	}
	r := &region{ID: fmt.Sprintf("part-%d", len(w.regions)+1), Text: text, from: from}
	w.regions[r.ID] = r
	return r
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

func threadFor(doc vault.Document, id, text string, from, to int, quote string) (vault.Thread, bool) {
	for _, t := range doc.Threads {
		if t.ID != id || t.Status != "open" || t.DocumentID != doc.ID || t.Quote != quote {
			continue
		}
		a, b, ok := t.From, t.To, true
		if doc.Text != text {
			a, b, ok = merge.Reanchor(doc.Text, text, a, b, t.Quote, t.Prefix, t.Suffix)
		}
		return t, ok && a == from && b == to
	}
	return vault.Thread{}, false
}

func (w *work) include(name, text string, budget int) {
	parts, omitted := retrieve(name, text, w.Prompt, budget)
	w.in.ReadOnly = append(w.in.ReadOnly, parts...)
	if omitted {
		w.in.Omissions = append(w.in.Omissions, "Only relevant excerpts of "+name+" were included.")
	}
}

func (w *work) discussion(messages []vault.Message) {
	start, remaining := len(messages), discussionBytes
	for start > 0 && len(messages)-start < 12 {
		n := len(messages[start-1].Text)
		if n > remaining {
			break
		}
		remaining -= n
		start--
	}
	if start > 0 {
		w.in.Omissions = append(w.in.Omissions, "Earlier discussion was omitted.")
	}
	for _, m := range messages[start:] {
		w.in.History = append(w.in.History, exchange{Author: m.Author, Text: m.Text})
	}
}
