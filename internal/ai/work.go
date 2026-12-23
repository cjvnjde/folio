package ai

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"slices"
	"strings"
	"time"

	"folio/internal/vault"
)

// The most files that a request can attach, link and offer together.
const maxFiles = 6

// documents is the part of the vault that the assistant reads.
type documents interface {
	Tree() ([]vault.Entry, int64)
	Find(ctx context.Context, query, folder, tag string) []vault.Hit
	Lookup(string) (vault.Entry, bool)
	Read(string) (vault.Document, error)
	Tags() []vault.Tag
	Relocate(text, from, to string) string
	Asset(string) (*os.File, vault.Entry, error)
}

// input is the owner's message to the model, sent as JSON.
type input struct {
	Files       []fileLink `json:"files,omitempty"`
	Instruction string     `json:"instruction"`
	Now         string     `json:"now"`
	Document    string     `json:"document"`
	Page        string     `json:"page,omitempty"`
	History     []Remark   `json:"discussion,omitempty"`
	ReadOnly    []fragment `json:"readOnly,omitempty"`
	Images      []string   `json:"imageNames,omitempty"`
	PDFs        []string   `json:"pdfNames,omitempty"`
	Selection   bool       `json:"selection,omitzero"`
	Before      string     `json:"readOnlyBefore,omitempty"`
	After       string     `json:"readOnlyAfter,omitempty"`
	Lines       int        `json:"lines,omitzero"`
	Bytes       int        `json:"bytes,omitzero"`
	Passages    []*region  `json:"passages,omitempty"`
	Editable    *region    `json:"editable,omitempty"`
	Canvases    []string   `json:"canvases,omitempty"`
	Omissions   []string   `json:"omissions,omitempty"`
}

// work is one run: the checked request, what the model may see and edit, and
// how far the run got. Only the goroutine of the run uses it.
type work struct {
	RunRequest
	docs documents
	web  webAccess
	now  time.Time      // on the owner's clock
	send func(RunEvent) // events of the run, once it started

	in        input
	media     []contentPart          // pictures and PDFs, in the order of their names in the input
	available map[string]vault.Entry // attachments offered by path but not read yet
	threads   []vault.Thread         // of the page, never sent without a comment tool call

	scope   string                // the text to change: the selection or the whole page
	regions map[string]*region    // editable parts of the scope the model has seen
	foreign map[string]noteRegion // editable parts of other notes it has read

	toolHistory []message // calls and results so far

	ask      func(context.Context, CanvasCall) (CanvasResult, error) // the browser
	canvases []*canvas                                               // those the run saw or changed
	views    []canvasView                                            // new pictures of them for the model
	blind    bool                                                    // the model takes no pictures

	// Budgets
	callsLeft      int
	lookups        int
	pageCalls      int
	mediaBytes     int
	toolBytes      int
	reasoningBytes int
}

// prepare checks a request against the vault and collects what the model gets.
func (s *Service) prepare(q RunRequest) (*work, error) {
	if !validRequest(q) {
		return nil, errRequest
	}
	if err := chooseModel(&q, s.Config()); err != nil {
		return nil, err
	}
	if q.ThreadID == "" && q.ConversationID == "" {
		q.ConversationID = q.ID
	}
	now := time.Now()
	if q.Now != "" {
		var err error
		if now, err = time.Parse(time.RFC3339, q.Now); err != nil {
			return nil, errRequest
		}
	}
	doc, err := s.snapshotOf(q)
	if err != nil {
		return nil, err
	}
	w := &work{
		RunRequest: q, docs: s.docs, web: s.web, now: now, scope: q.Text, callsLeft: s.maxCalls,
		in:        input{Instruction: q.Prompt, Now: now.Format("Monday, " + time.RFC3339), Document: doc.Path},
		available: make(map[string]vault.Entry), regions: make(map[string]*region), foreign: make(map[string]noteRegion),
	}
	if inChat(w) {
		w.threads = doc.Threads
		w.in.Page = "/n/" + q.DocumentID
	}
	if err := w.selectTarget(doc); err != nil {
		return nil, err
	}
	if err := w.attach(); err != nil {
		return nil, err
	}
	w.listCanvases()
	if err := w.showTarget(); err != nil {
		return nil, err
	}
	return w, nil
}

func validRequest(q RunRequest) bool {
	if !vault.ValidID(q.DocumentID) || strings.TrimSpace(q.Prompt) == "" {
		return false
	}
	if len(q.Text) > vault.MaxNoteBytes || strings.ContainsRune(q.Text, 0) {
		return false
	}
	if len(q.ContextIDs)+len(q.LinkIDs)+len(q.AutoIDs) > maxFiles || q.Theme != "" && q.Theme != ThemeLight && q.Theme != ThemeDark {
		return false
	}
	if q.ThreadID != "" {
		return vault.ValidID(q.ThreadID) && q.Selection != nil && q.ConversationID == "" && len(q.Passages) == 0
	}
	if q.ConversationID != "" && !vault.ValidID(q.ConversationID) {
		return false
	}
	return len(q.Passages) == 0 || len(q.Passages) <= maxPassages && q.Selection == nil
}

// chooseModel fills in the owner's defaults and refuses what is not turned on.
func chooseModel(q *RunRequest, cfg Config) error {
	if q.Model == "" {
		q.Model = cfg.Model
	}
	if q.Model == cfg.Model && q.ReasoningEffort == "" {
		q.ReasoningEffort = cfg.DefaultEffort
	}
	levels, enabled := cfg.Models[q.Model]
	if !enabled || q.ReasoningEffort != "" && !slices.Contains(levels, q.ReasoningEffort) {
		return requestError{400, "Choose an available AI model and thinking level."}
	}
	return nil
}

// snapshotOf reads the note that a request is about. The text of the request
// can be newer than the note, but must not come from another version of it.
func (s *Service) snapshotOf(q RunRequest) (vault.Document, error) {
	hash := sha256.Sum256([]byte(q.Text))
	if q.Hash != hex.EncodeToString(hash[:]) {
		return vault.Document{}, errSnapshot
	}
	doc, err := s.docs.Read(q.DocumentID)
	if err != nil || doc.Kind != vault.KindNote || doc.Deleted {
		return vault.Document{}, errRequest
	}
	if q.BaseRevision < 1 || q.BaseRevision > doc.Revision {
		return vault.Document{}, errSnapshot
	}
	return doc, nil
}
