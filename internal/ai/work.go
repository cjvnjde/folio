package ai

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json/jsontext"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"folio/internal/pdf"
	"folio/internal/sandbox"
	"folio/internal/sheet"
	"folio/internal/tools"
	"folio/internal/vault"

	"github.com/maximhq/bifrost/core/schemas"
)

// The most files that a request can attach, link and offer together.
const maxFiles = 6

// The longest text that tells what is picked in the open file, in bytes.
const maxSelected = 4 << 10

// input is the owner's message to the model, sent as JSON.
type input struct {
	// Summary stands for the messages of the chat up to this one, which then has
	// nothing but the instruction.
	Summary      string  `json:"summary,omitempty"`
	AboutSummary string  `json:"aboutSummary,omitempty"`
	Memory       []known `json:"memory,omitempty"`
	// Forgotten are the IDs of lines of memory that are gone since an earlier message.
	Forgotten []string `json:"forgottenMemory,omitempty"`
	sentRules
	sentSkills
	sentFolder
	// Guides are newly recalled guide topics delivered in this turn's message on
	// warm chats so the cached system prompt prefix stays unchanged.
	Guides map[string]string `json:"guides,omitempty"`
	// Changed are the paths of files that differ from what the model has: sendChanged.
	Changed      []string       `json:"changed,omitempty"`
	Files        []fileLink     `json:"files,omitempty"`
	Folders      []string       `json:"folders,omitempty"`
	AboutFolders string         `json:"aboutFolders,omitempty"`
	Instruction  string         `json:"instruction"`
	AboutChats   string         `json:"aboutChats,omitempty"`
	Now          string         `json:"now,omitempty"`
	Theme        Theme          `json:"theme,omitempty"`
	Document     string         `json:"document,omitempty"`
	Page         string         `json:"page,omitempty"`
	History      []Remark       `json:"discussion,omitempty"`
	ReadOnly     []fragment     `json:"readOnly,omitempty"`
	Images       []string       `json:"imageNames,omitempty"`
	Repeated     []string       `json:"imagesInEarlierMessages,omitempty"`
	Selection    bool           `json:"selection,omitzero"`
	Before       string         `json:"readOnlyBefore,omitempty"`
	After        string         `json:"readOnlyAfter,omitempty"`
	Whole        *part          `json:"wholePage,omitempty"`
	Passages     []part         `json:"passages,omitempty"`
	Editable     *part          `json:"editable,omitempty"`
	AboutAnchors string         `json:"aboutAnchors,omitempty"`
	Open         *openFile      `json:"open,omitempty"`
	Parts        []pointedPart  `json:"parts,omitempty"`
	Canvases     []string       `json:"canvases,omitempty"`
	Picture      *seenPicture   `json:"picture,omitempty"`
	Servers      []offered      `json:"servers,omitempty"`
	AskFirst     bool           `json:"askFirst,omitzero"`
	Target       *place         `json:"target,omitempty"`
	Schema       jsontext.Value `json:"schema,omitempty"`
	Omissions    []string       `json:"omissions,omitempty"`
}

// known is a line of memory.
type known struct {
	ID   string `json:"id"`
	Text string `json:"text"`
	// More tells that the line has details, for read_memory.
	More bool `json:"more,omitzero"`
}

// work is one run: the checked request, what the model may see and change, and
// how far the run got. Only the goroutine of the run uses it.
type work struct {
	RunRequest
	changes     // and with them the vault as the run sees it
	web         *tools.WebAccess
	pdfs        *pdf.Reader
	sheets      *sheet.Engine
	sandbox     *sandbox.Client
	canScreen   bool
	decide      func(ctx context.Context, req *schemas.BifrostDecisionRequest) (*schemas.BifrostDecisionResponse, spending, error)
	lookBack    func(ctx context.Context, query, chat string, from int) (tools.Fields, error)
	now         time.Time      // on the owner's clock
	since       time.Time      // copies of web pages from then on are new enough
	attachments string         // folder for new ones
	uploadLimit int64          // of a file, in bytes
	send        func(RunEvent) // events of the run, once it started
	answered    bool           // the whole answer was sent

	owner       Personal // what they want in every chat
	in          input
	media       []contentPart  // pictures, in the order of their names in the input
	along       *alongside     // the files that go along, before withoutRepeats
	rules       rules          // of the owner for this place, before sendOnce
	skills      []offeredSkill // skills in scope for this place, before sendOnce
	folder      vault.Entry    // the owning folder of a folder chat, if any
	page        string         // the note that this run is about, or empty
	folderIndex folderState    // the index of folder, before sendOnce
	// The same for the memory and the MCP servers.
	reminded []known
	offers   []offered
	found    map[string]string // the hashes of all files when the run began, by path
	scope    string            // the text to change: the selection or the whole page
	// The one place that a scheduled task can change. Without it, a run belongs
	// to a message or comment of the owner.
	target *target

	parent  string   // the turn that this message follows
	earlier []turn   // the chat before this message
	topics  []string // of the guide that the model has
	known   []string // those of them that are in the instructions
	warm    bool     // the provider can still have the chat as it was sent

	outside
	hearing
	asking
	crew
	scratchpad
	journal     *journal   // what is saved of the run, or nil for a task
	added       []Addition // to the message, before the server started again
	resumed     bool       // it was admitted before the server started again
	leaves      bool       // changes that have to be saved
	patient     bool       // it waits for a provider that is gone for hours
	attempt     attempt    // at the same place in the chat, without an answer
	toolHistory []message  // calls and results so far
	so          pieces     // of the answer that the model writes now
	said        []byte     // of its last part, until that is whole
	activity    []Activity // the same for the owner
	unseen      string     // why the tools show no more pictures, if they don't
	papers      []string   // that the results of tools name

	callsLeft      int // of the provider
	writtenBytes   int
	reasoningBytes int
	circle
	proofs
	scale float64    // how many tokens a request has for each that Folio counts
	spent []spending // for each request to a model
}

// newWork is a run with all that the server has for it. The tools and instructions depend on
// that, and with them what the provider has in its cache. Only the studio comes later, because
// a scheduled task has none.
func (s *Service) newWork(q RunRequest, now time.Time) *work {
	return &work{
		RunRequest: q, web: s.web, pdfs: s.pdfs, sheets: s.sheets, sandbox: s.sandbox, canScreen: s.hasDecisionModel(), now: now, since: time.Now(),
		attachments: s.attachments, uploadLimit: s.uploadLimit, callsLeft: s.maxCalls, crew: s.crew(),
		changes: changes{staged: stage(s.docs), run: q.ID, canvases: map[string]*canvas{}, icons: map[string]vault.Icon{}},
	}
}

// prepare checks a request against the vault and collects what the model gets.
func (s *Service) prepare(q RunRequest) (*work, error) {
	if !validRequest(q) {
		return nil, errRequest
	}
	if q.NewPicture != nil {
		if s.Config().ImageModel == "" {
			return nil, errNoPictures
		}
	} else if err := chooseModel(&q, s.Config()); err != nil {
		return nil, err
	}
	if q.inChat() && q.ConversationID == "" {
		q.ConversationID = q.ID
	}
	now := time.Now()
	if q.Now != "" {
		var err error
		if now, err = time.Parse(time.RFC3339, q.Now); err != nil {
			return nil, errRequest
		}
	}
	var folder vault.Entry
	page := cmp.Or(q.PageID, q.DocumentID)
	if q.DocumentID != "" {
		if e, ok := s.docs.Lookup(q.DocumentID); ok && e.Kind == vault.KindFolder {
			if e.Deleted {
				return nil, errTrashed
			}
			if !q.inChat() {
				return nil, errRequest
			}
			folder, page = e, q.PageID
			if page == "" && (q.Text != "" || q.BaseRevision != 0 || q.Selection != nil || len(q.inPageFor("", true)) > 0) {
				return nil, errRequest
			}
		}
	}
	w := s.newWork(q, now)
	w.scope, w.folder, w.page = q.Text, folder, page
	w.in = input{Instruction: q.Prompt, AboutChats: explainLinks(q.Prompt), Now: now.Format("Monday, " + time.RFC3339), Theme: q.Theme}
	w.changes.page, w.thread = page, q.ThreadID
	if q.Open != nil {
		w.changes.openFile = q.Open.ID
	}
	if w.NewPicture == nil {
		s.introduce(w, s.activeServers())
	}
	var err error
	if w.mentioned, err = s.mentioned(q); err != nil {
		return nil, err
	}
	if w.onPage() {
		doc, err := s.snapshotOf(q, w.page)
		if err != nil {
			return nil, err
		}
		w.in.Document, w.in.Page = doc.Path, "/n/"+doc.ID
		w.open(doc, q.Text)
		if err := w.selectTarget(doc); err != nil {
			return nil, err
		}
	}
	if err := w.attach(); err != nil {
		return nil, err
	}
	w.showFolder()
	if err := w.showParts(); err != nil {
		return nil, err
	}
	w.showOpen()
	if w.onPage() {
		w.listCanvases()
		if err := w.showTarget(); err != nil {
			return nil, err
		}
		if err := w.showPicture(); err != nil {
			return nil, err
		}
	}
	if err := w.showRules(); err != nil {
		return nil, err
	}
	if w.NewPicture == nil {
		w.showSkills()
		w.preloadSkills(s)
	}
	if err := s.remind(w); err != nil {
		return nil, err
	}
	if w.inChat() {
		if w.parent, err = s.parentOf(q); err != nil {
			return nil, err
		}
		if w.since, err = s.begun(q.ConversationID, w.since); err != nil {
			return nil, err
		}
	}
	return w, nil
}

// A page of the web can change, so a chat of many days gets it again after this time.
const keptPages = 24 * time.Hour

// begun is when a chat began. The pages that it opened since then are still as it knows
// them, and don't have to be loaded again for each message.
func (s *Service) begun(chat string, now time.Time) (time.Time, error) {
	var first sql.NullInt64
	if err := s.db.QueryRow(`SELECT MIN(started) FROM ai_turns WHERE conversation_id=?`, chat).Scan(&first); err != nil {
		return now, errHistory
	}
	if !first.Valid {
		return now, nil
	}
	if at := time.UnixMilli(first.Int64); at.After(now.Add(-keptPages)) {
		return at, nil
	}
	return now.Add(-keptPages), nil
}

// noteID is the note that a message is about, which its text and offsets are of. It is
// empty for a standalone or folder chat unless a note is open beside it.
func (w *work) noteID() string { return w.page }

// onPage tells whether the run is about a page that it can change.
func (w *work) onPage() bool { return w.page != "" }

// onFolder tells whether the chat belongs to a folder.
func (w *work) onFolder() bool { return w.folder.ID != "" }

// noteID on a raw request without vault lookup treats DocumentID as the note unless empty.
func (q RunRequest) noteID() string { return cmp.Or(q.PageID, q.DocumentID) }

// remind gives the run what the owner wrote for all chats, and the memory.
func (s *Service) remind(w *work) (err error) {
	w.readAt = time.Now()
	if w.owner, err = s.personal(context.Background()); err != nil {
		return errHistory
	}
	w.lines, w.in.AskFirst = w.owner.Memories, w.owner.AskFirst
	for _, m := range w.lines {
		w.reminded = append(w.reminded, known{m.ID, m.Text, m.Details != ""})
	}
	w.in.Memory = w.reminded
	return nil
}

func validRequest(q RunRequest) bool {
	if strings.TrimSpace(q.Prompt) == "" {
		return false
	}
	if q.DocumentID != "" && !vault.ValidID(q.DocumentID) || q.PageID != "" && (!vault.ValidID(q.PageID) || !q.inChat()) {
		return false
	}
	if q.noteID() == "" && (q.Text != "" || q.BaseRevision != 0 || q.ThreadID != "" || q.Selection != nil || len(q.inPage()) > 0) {
		return false
	}
	if len(q.Text) > vault.MaxNoteBytes || strings.ContainsRune(q.Text, 0) || !validJoined(q) {
		return false
	}
	if len(q.ContextIDs)+len(q.LinkIDs)+len(q.AutoIDs) > maxFiles || len(q.Skills) > 16 || q.Theme != "" && q.Theme != ThemeLight && q.Theme != ThemeDark {
		return false
	}
	if o := q.Open; o != nil && (!vault.ValidID(o.ID) || o.Page < 0 || len(o.Selected) > maxSelected || !utf8.ValidString(o.Selected)) {
		return false
	}
	if q.NewPicture != nil {
		_, ok := q.newPlace()
		return ok && q.DocumentID != "" && q.ThreadID == "" && q.ConversationID == "" && q.Selection == nil && len(q.Passages) == 0 && q.Picture == nil
	}
	if p := q.Picture; p != nil && (q.ThreadID == "" || !vault.ValidID(p.ID) || p.Hash == "" || !validMarks(p.Marks)) {
		return false
	}
	if q.ThreadID != "" {
		return vault.ValidID(q.ThreadID) && q.Selection != nil && q.ConversationID == "" && len(q.Passages) == 0
	}
	if q.ConversationID != "" && !vault.ValidID(q.ConversationID) {
		return false
	}
	return len(q.Passages) == 0 || validPassages(q.Passages) && q.Selection == nil
}

// chooseModel fills in the owner's defaults and refuses what is not turned on.
func chooseModel(q *RunRequest, cfg Config) error {
	if q.Model == "" {
		q.Model = cfg.Model
	}
	if q.ReasoningEffort == "" {
		q.ReasoningEffort = cfg.effort(q.Model)
	}
	levels, enabled := cfg.Models[q.Model]
	if !enabled || q.ReasoningEffort != "" && !slices.Contains(levels, q.ReasoningEffort) {
		return requestError{400, "Choose an available AI model and thinking level."}
	}
	return nil
}

// snapshotOf reads the note that a request is about. The text of the request
// can be newer than the note, but must not come from another version of it.
func (s *Service) snapshotOf(q RunRequest, id string) (vault.Document, error) {
	if q.Hash != hashOf(q.Text) {
		return vault.Document{}, errSnapshot
	}
	if e, _ := s.docs.Lookup(id); e.Kind == vault.KindNote && e.Deleted {
		return vault.Document{}, errTrashed
	}
	doc, err := s.docs.Read(id)
	if err != nil || doc.Kind != vault.KindNote {
		return vault.Document{}, errRequest
	}
	if q.BaseRevision < 1 || q.BaseRevision > doc.Revision {
		return vault.Document{}, errSnapshot
	}
	return doc, nil
}
