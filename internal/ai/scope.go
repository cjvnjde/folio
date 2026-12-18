package ai

import (
	"bytes"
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
	"unicode/utf8"

	"folio/internal/merge"
	"folio/internal/vault"
)

const maxNoteBytes = 4 << 20

type documents interface {
	Read(string) (vault.Document, error)
	Asset(string) (*os.File, vault.Entry, error)
}

type selection struct {
	From  *int   `json:"from"`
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
	Selection       *selection `json:"selection"`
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

type input struct {
	Instruction string     `json:"instruction"`
	Document    string     `json:"document"`
	Page        string     `json:"page,omitempty"`
	History     []exchange `json:"discussion,omitempty"`
	ReadOnly    []fragment `json:"readOnly,omitempty"`
	Images      []string   `json:"imageNames,omitempty"`
	Selection   bool       `json:"selection,omitempty"`
	Before      string     `json:"readOnlyBefore,omitempty"`
	After       string     `json:"readOnlyAfter,omitempty"`
	Outline     []string   `json:"outline,omitempty"`
	Editable    *region    `json:"editable,omitempty"`
	Omissions   []string   `json:"omissions,omitempty"`
}

type work struct {
	request
	in           input
	scope        string
	start        int // byte offset in the submitted snapshot
	plan         []section
	images       []string
	callsLeft    int
	threads      []vault.Thread // page snapshot, never sent without a comment tool call
	toolHistory  []message
	commentBytes int
}

var (
	errSnapshot = errors.New("The editor snapshot or selection no longer matches. Sync and send again.")
	errRequest  = errors.New("Invalid AI request, document, or scope.")
	errContext  = errors.New("Choose up to six live notes, UTF-8 text attachments, or PNG, JPEG, GIF and WebP images (2 MiB per attachment).")
)

func (s *Service) prepare(q request) (*work, error) {
	if !vault.ValidID(q.DocumentID) || q.Text == nil || len(*q.Text) > maxNoteBytes || strings.ContainsRune(*q.Text, 0) ||
		strings.TrimSpace(q.Prompt) == "" || len(q.Prompt) > 8192 || len(q.ContextIDs) > 6 {
		return nil, errRequest
	}
	if q.Model == "" {
		q.Model = s.config.Model
	}
	levels, allowed := s.config.Models[q.Model]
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
	w := &work{request: q, scope: text, callsLeft: s.maxCalls, in: input{Instruction: q.Prompt, Document: doc.Path}}
	if q.ThreadID == "" {
		w.threads = doc.Threads
		w.in.Page = "/n/" + q.DocumentID
	}
	if sel := q.Selection; sel != nil {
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
		w.scope, w.start, w.in.Selection = quote, len(prefix), true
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
	imageBytes := 0
	for _, id := range q.ContextIDs {
		if !vault.ValidID(id) || seen[id] {
			return nil, errContext
		}
		seen[id] = true
		other, err := s.docs.Read(id)
		if err != nil || other.Deleted {
			return nil, errContext
		}
		budget := (12 << 10) / len(q.ContextIDs)
		switch other.Kind {
		case "note":
			w.include(other.Path, other.Text, budget)
		case "asset":
			data, err := s.attachment(other.Entry)
			if err != nil {
				return nil, err
			}
			switch mime := http.DetectContentType(data); mime {
			case "image/png", "image/jpeg", "image/gif", "image/webp":
				imageBytes += len(data)
				w.images = append(w.images, "data:"+mime+";base64,"+base64.StdEncoding.EncodeToString(data))
				w.in.Images = append(w.in.Images, other.Path)
			default:
				switch strings.ToLower(path.Ext(other.Path)) {
				case ".txt", ".csv", ".tsv", ".json", ".yaml", ".yml", ".xml", ".html", ".md", ".log":
					if !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
						return nil, errContext
					}
					w.include(other.Path, string(data), budget)
				default:
					return nil, errContext
				}
			}
		default:
			return nil, errContext
		}
	}
	// Account for every transmission, including follow-ups after reading comments.
	if imageBytes > 0 {
		w.callsLeft = min(w.callsLeft, (16<<20)/imageBytes)
	}
	// Large scopes can still answer questions. Never offer a partial edit.
	if len(w.scope) <= regionBytes*w.callsLeft {
		w.plan = editPlan(w.scope)
	}
	if len(w.plan) == 0 || len(w.plan) > w.callsLeft {
		w.plan = nil
		w.include(doc.Path, w.scope, 24<<10)
		if w.in.Selection {
			w.in.Before, w.in.After = right(text[:w.start], 512), left(text[w.start+len(w.scope):], 512)
		}
	} else if len(w.plan) > 1 {
		for i, piece := range w.plan {
			w.in.Outline = append(w.in.Outline, fmt.Sprintf("part-%d %s", i+1, piece.heading))
		}
	}
	return w, nil
}

func (s *Service) attachment(entry vault.Entry) ([]byte, error) {
	const limit = 2 << 20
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
	start, remaining := len(messages), 8192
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
