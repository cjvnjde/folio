package ai

import (
	"time"

	"folio/internal/tools"
	"folio/internal/vault"
)

// This file has the JSON bodies of the assistant's routes (routes.go). The
// browser's copy in web/src/api/wire is generated from it: run
// ./scripts/check.sh --fix after a change, and update contributing/api.md.
//
// Some of these types are also what the model sends for a picture. Its JSON
// Schema is beside the code that handles the call.

// ProviderSource tells whether an AI provider or MCP server came from the server
// environment or from Settings.
type ProviderSource string

const (
	ProviderSourceEnv      ProviderSource = "env"
	ProviderSourceSettings ProviderSource = "settings"
)

// ConnectionStatus tells whether an AI provider or MCP server is active or turned
// off because of a problem.
type ConnectionStatus string

const (
	ConnectionStatusActive     ConnectionStatus = "active"
	ConnectionStatusDuplicate  ConnectionStatus = "duplicate"
	ConnectionStatusKeyMissing ConnectionStatus = "key_missing"
	ConnectionStatusBlocked    ConnectionStatus = "blocked"
)

// ProviderProtocol selects which wire protocol Folio speaks to an AI provider.
// Empty or "auto" detects the protocol from the endpoint hostname.
type ProviderProtocol string

const (
	ProviderProtocolAuto       ProviderProtocol = "auto"
	ProviderProtocolOpenAI     ProviderProtocol = "openai"
	ProviderProtocolOpenRouter ProviderProtocol = "openrouter"
	ProviderProtocolAnthropic  ProviderProtocol = "anthropic"
	ProviderProtocolGemini     ProviderProtocol = "gemini"
)

// ProviderInfo describes a configured AI provider without exposing its API key.
type ProviderInfo struct {
	ID               string           `json:"id"`
	Name             string           `json:"name"`
	URL              string           `json:"url,omitempty"`
	Host             string           `json:"host"`
	Protocol         ProviderProtocol `json:"protocol,omitempty"`
	ResolvedProtocol ProviderProtocol `json:"resolvedProtocol,omitempty"`
	Source           ProviderSource   `json:"source"`
	HasKey           bool             `json:"hasKey,omitzero"`
	Local            bool             `json:"local,omitzero"`
	Status           ConnectionStatus `json:"status"`
	// Issue explains why the provider is turned off when Status is not active.
	Issue string `json:"issue,omitempty"`
}

// Config is how the assistant is set up: whether a provider is configured
// and which of its models the owner turned on.
type Config struct {
	Configured bool `json:"configured"`
	// Endpoint is the provider's origin, to show where prompts go.
	Endpoint      string `json:"endpoint"`
	ModelSettings `tstype:",extends"`
	// Providers are all configured AI providers from the environment and Settings.
	Providers []ProviderInfo `json:"providers,omitempty"`
	// Servers are the active MCP servers that the assistant can use, and that a
	// message can mention.
	Servers []ServerInfo `json:"servers,omitempty"`
	// AllServers lists all MCP servers (including inactive Settings entries) for Settings.
	AllServers []ServerInfo `json:"allServers,omitempty"`
	// SecretsProtected reports whether SECRETS_KEY or SECRETS_KEY_FILE encrypts
	// credentials stored from Settings outside the data folder.
	SecretsProtected bool `json:"secretsProtected,omitzero"`
	// LocalHosts are the local host:port addresses allowed for Settings integrations.
	LocalHosts []string `json:"localHosts,omitempty"`
	// CanManage reports whether Settings can add AI providers and MCP servers.
	CanManage bool `json:"canManage,omitzero"`
	// Windows maps enabled chat model IDs to their context windows, when known.
	Windows map[string]ModelWindow `json:"windows,omitempty"`
	// Search is the current summary of web, paper, and semantic vault search settings.
	Search *SearchSettingsView `json:"search,omitempty"`
}

// ModelWindow is how many tokens a model can read and write at once.
type ModelWindow struct {
	Size int `json:"size"`
	// Room is how many of them a chat can fill before it is compacted.
	Room int `json:"room"`
}

// MCPToolInfo summarizes one tool offered by an MCP server, for Settings.
type MCPToolInfo struct {
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	ReadOnly    bool   `json:"readOnly,omitzero"`
}

// ServerInfo is an MCP server that the owner set up for the assistant.
type ServerInfo struct {
	ID string `json:"id,omitempty"`
	// Name is what comes after "@" in a message.
	Name   string           `json:"name"`
	URL    string           `json:"url,omitempty"`
	Host   string           `json:"host"`
	Source ProviderSource   `json:"source,omitempty"`
	Header string           `json:"header,omitempty"`
	Allow  []string         `json:"allow,omitempty"`
	Tools  []MCPToolInfo    `json:"tools,omitempty"`
	HasKey bool             `json:"hasKey,omitzero"`
	Local  bool             `json:"local,omitzero"`
	Status ConnectionStatus `json:"status,omitempty"`
	Issue  string           `json:"issue,omitempty"`
}

// ProviderInput is the body of POST /api/ai/providers and PUT /api/ai/providers/{id}.
type ProviderInput struct {
	Name     string           `json:"name"`
	URL      string           `json:"url"`
	Protocol ProviderProtocol `json:"protocol,omitempty"`
	Key      string           `json:"key,omitempty"`
	Password string           `json:"password,omitempty"`
}

// MCPServerInput is the body of POST /api/ai/servers and PUT /api/ai/servers/{id}.
type MCPServerInput struct {
	Name  string `json:"name"`
	URL   string `json:"url"`
	Token string `json:"token,omitempty"`
	// ClearToken removes the saved token. Without it and a new one, the token stays.
	ClearToken bool     `json:"clearToken,omitzero"`
	Header     string   `json:"header,omitempty"`
	Allow      []string `json:"allow,omitempty"`
	Password   string   `json:"password,omitempty"`
}

// ProviderTestInput is the body of POST /api/ai/providers/test.
// When URL is empty, Folio tests the saved or env provider identified by ID.
type ProviderTestInput struct {
	ID       string           `json:"id,omitempty"`
	URL      string           `json:"url,omitempty"`
	Protocol ProviderProtocol `json:"protocol,omitempty"`
	Key      string           `json:"key,omitempty"`
	Password string           `json:"password,omitempty"`
}

// MCPServerTestInput is the body of POST /api/ai/servers/test.
// When URL is empty, Folio tests the saved or env MCP server identified by ID or Name.
type MCPServerTestInput struct {
	ID       string `json:"id,omitempty"`
	Name     string `json:"name,omitempty"`
	URL      string `json:"url,omitempty"`
	Token    string `json:"token,omitempty"`
	Header   string `json:"header,omitempty"`
	Password string `json:"password,omitempty"`
}

// ConnectionTestResult is the response of POST /api/ai/providers/test, POST /api/ai/servers/test,
// and POST /api/ai/search/test.
type ConnectionTestResult struct {
	OK        bool          `json:"ok"`
	Count     int           `json:"count,omitzero"`
	LatencyMS int           `json:"latencyMs,omitzero"`
	Error     string        `json:"error,omitempty"`
	Tools     []MCPToolInfo `json:"tools,omitempty"`
}

// SearchBackendKind names the configured web search backend.
type SearchBackendKind string

const (
	SearchBackendOff        SearchBackendKind = "off"
	SearchBackendAuto       SearchBackendKind = "auto"
	SearchBackendBrave      SearchBackendKind = "brave"
	SearchBackendSearXNG    SearchBackendKind = "searxng"
	SearchBackendTavily     SearchBackendKind = "tavily"
	SearchBackendExa        SearchBackendKind = "exa"
	SearchBackendOpenRouter SearchBackendKind = "openrouter"
)

// SearchSettingsView is the public state of Settings → AI → Search (without secrets).
type SearchSettingsView struct {
	WebBackend SearchBackendKind `json:"webBackend"`
	WebURL     string            `json:"webUrl,omitempty"`
	WebHasKey  bool              `json:"webHasKey,omitzero"`
	// WebIssue explains why the saved key of the web search can't be used.
	WebIssue          string `json:"webIssue,omitempty"`
	WebFromEnv        bool   `json:"webFromEnv,omitzero"`
	WebEnvLabel       string `json:"webEnvLabel,omitempty"`
	WebKillSwitch     bool   `json:"webKillSwitch,omitzero"`
	WebLocal          bool   `json:"webLocal,omitzero"`
	OpenRouterEngine  string `json:"openRouterEngine,omitempty"`
	OpenRouterMode    string `json:"openRouterMode,omitempty"`
	PapersEnabled     bool   `json:"papersEnabled"`
	PapersOpenAlexKey bool   `json:"papersOpenAlexKey,omitzero"`
	PapersOpenAlexEnv bool   `json:"papersOpenAlexEnv,omitzero"`
	PapersS2Key       bool   `json:"papersS2Key,omitzero"`
	// PapersIssue is the same for the keys of the paper search, which goes on without them.
	PapersIssue   string `json:"papersIssue,omitempty"`
	SemanticModel string `json:"semanticModel,omitempty"`
}

// SearchSettingsInput is the body of PUT /api/ai/search.
type SearchSettingsInput struct {
	WebBackend         SearchBackendKind `json:"webBackend,omitempty"`
	WebURL             string            `json:"webUrl,omitempty"`
	WebKey             string            `json:"webKey,omitempty"`
	OpenRouterEngine   string            `json:"openRouterEngine,omitempty"`
	OpenRouterMode     string            `json:"openRouterMode,omitempty"`
	PapersEnabled      *bool             `json:"papersEnabled,omitempty"`
	OpenAlexKey        string            `json:"openAlexKey,omitempty"`
	ClearOpenAlexKey   bool              `json:"clearOpenAlexKey,omitzero"`
	SemanticScholarKey string            `json:"semanticScholarKey,omitempty"`
	ClearS2Key         bool              `json:"clearS2Key,omitzero"`
	SemanticModel      *string           `json:"semanticModel,omitempty"`
	Password           string            `json:"password,omitempty"`
}

// SearchTestInput is the body of POST /api/ai/search/test.
type SearchTestInput struct {
	Kind               string            `json:"kind"` // "web" or "papers"
	WebBackend         SearchBackendKind `json:"webBackend,omitempty"`
	WebURL             string            `json:"webUrl,omitempty"`
	WebKey             string            `json:"webKey,omitempty"`
	OpenRouterEngine   string            `json:"openRouterEngine,omitempty"`
	OpenRouterMode     string            `json:"openRouterMode,omitempty"`
	OpenAlexKey        string            `json:"openAlexKey,omitempty"`
	SemanticScholarKey string            `json:"semanticScholarKey,omitempty"`
	Password           string            `json:"password,omitempty"`
}

// CachedEmbeddingModel summarizes a model's derived vectors stored in state/app.sqlite.
type CachedEmbeddingModel struct {
	Model  string `json:"model"`
	Files  int    `json:"files"`
	Chunks int    `json:"chunks"`
	Bytes  int64  `json:"bytes"`
}

// SearchIndexStatus reports offline lexical + PDF coverage and optional semantic index progress.
type SearchIndexStatus struct {
	Offline      vault.SearchIndexStats `json:"offline"`
	State        string                 `json:"state"` // "idle" | "indexing" | "ready" | "paused" | "error"
	DesiredModel string                 `json:"desiredModel,omitempty"`
	ActiveModel  string                 `json:"activeModel,omitempty"`
	IndexedFiles int                    `json:"indexedFiles,omitzero"`
	TotalFiles   int                    `json:"totalFiles,omitzero"`
	// PartialFiles have a text that the model refused since the server started.
	PartialFiles int    `json:"partialFiles,omitzero"`
	Chunks       int    `json:"chunks,omitzero"`
	Bytes        int64  `json:"bytes,omitzero"`
	Error        string `json:"error,omitempty"`
	// QueryError is why the last search by meaning failed.
	QueryError   string                 `json:"queryError,omitempty"`
	CachedModels []CachedEmbeddingModel `json:"cachedModels,omitempty"`
}

// SearchIndexEstimate is the response of GET /api/ai/search/estimate: what an index would
// send to the provider now.
type SearchIndexEstimate struct {
	Files  int `json:"files"`
	Tokens int `json:"tokens"`
	// Cost is in US dollars, or absent when nobody knows the price of the model.
	Cost *float64 `json:"cost,omitempty"`
	// Local models cost nothing.
	Local bool `json:"local,omitzero"`
}

// SearchStatusResponse is the response of GET /api/ai/search and PUT /api/ai/search.
type SearchStatusResponse struct {
	Settings SearchSettingsView `json:"settings"`
	Index    SearchIndexStatus  `json:"index"`
	Config   *Config            `json:"config,omitempty"`
}

// ModelSettings are the owner's choices in Settings → AI, and the body of
// PUT /api/ai/models.
type ModelSettings struct {
	// Model is the default chat model, and DefaultEffort the thinking level that it
	// works with unless a message chooses another one.
	Model         string `json:"model"`
	DefaultEffort string `json:"defaultEffort,omitempty"`
	// Efforts are the same for the other chat models, by their ID. Those without one
	// have the level of the provider.
	Efforts map[string]string `json:"efforts,omitempty"`
	// Models maps each enabled chat model to its enabled thinking levels.
	Models      map[string][]string `json:"models"`
	ImageModel  string              `json:"imageModel"`
	ImageModels []string            `json:"imageModels"`
	// VoiceModel writes down what is said in a recording. Empty turns that off.
	VoiceModel string `json:"voiceModel"`
	// WordsModel suggests the next words while the owner writes. Empty turns that off.
	WordsModel string `json:"wordsModel"`
	// DecisionModel evaluates closed-set decisions (search reranking, claim checking,
	// pre-turn skill/topic routing, and bulk screening). Empty turns those off.
	DecisionModel string `json:"decisionModel,omitempty"`
	// Prices are what the owner wrote down for models, by their ID. The others have
	// that of a list, or none.
	Prices map[string]ModelPrice `json:"prices,omitempty"`
	// Advanced is asked for advice when something is hard, and Cheap searches and reads.
	// Each is one of Models, or empty. Then the default one does it.
	Advanced ModelChoice `json:"advanced,omitzero"`
	Cheap    ModelChoice `json:"cheap,omitzero"`
}

// ModelChoice is a model with its thinking level, which is empty for that of the provider.
type ModelChoice struct {
	Model  string `json:"model"`
	Effort string `json:"effort"`
}

// ModelPrice is what a model costs, in US dollars for a million tokens.
type ModelPrice struct {
	Read    float64 `json:"read"`
	Written float64 `json:"written"`
	// Cached is for what it reads again from the provider's cache, if that costs less.
	Cached *float64 `json:"cached,omitzero"`
}

// ModelRole is what a model is there for.
type ModelRole string

const (
	ModelRoleAdvanced ModelRole = "advanced"
	ModelRoleDefault  ModelRole = "default"
	ModelRoleCheap    ModelRole = "cheap"
	// The image model, which is chosen apart from the others.
	ModelRolePicture ModelRole = "picture"
	// The decision model, used for claim checking, routing, and bulk screening.
	ModelRoleDecision ModelRole = "decision"
)

// roles in the order in which the owner sees them.
var roles = []ModelRole{ModelRoleDefault, ModelRoleAdvanced, ModelRoleCheap, ModelRoleDecision, ModelRolePicture}

// ModelCost is what one model did for an answer, and about what that cost.
type ModelCost struct {
	Role  ModelRole `json:"role"`
	Model string    `json:"model"`
	Calls int       `json:"calls"`
	// Tokens that it read, those of them from the provider's cache, and those that it
	// wrote.
	Read    int `json:"read"`
	Cached  int `json:"cached"`
	Written int `json:"written"`
	// Cost is in US dollars, and absent when nobody knows the price.
	Cost *float64 `json:"cost,omitzero"`
	// Exact tells that the provider said it. Otherwise it comes from a list of prices.
	Exact bool `json:"exact,omitzero"`
}

// ChatCost is what a chat cost until an answer, with all versions of its messages. What
// ended without an answer is not in it.
type ChatCost struct {
	Cost float64 `json:"cost"` // in US dollars
	// Exact tells that the provider said all of it, and AtLeast that the price of
	// something is not known.
	Exact   bool `json:"exact,omitzero"`
	AtLeast bool `json:"atLeast,omitzero"`
}

// AvailableModel is a model the provider offers.
type AvailableModel struct {
	ID         string `json:"id"`
	ProviderID string `json:"providerId,omitempty"`
	Provider   string `json:"provider,omitempty"`
	Chat       bool   `json:"chat"`
	Image      bool   `json:"image"`
	Voice      bool   `json:"voice"`
	Embedding  bool   `json:"embedding,omitzero"`
	// Decision reports whether the provider serves this model on a native Decisions endpoint.
	Decision bool `json:"decision,omitzero"`
	// Levels are its thinking levels. Absent when the provider does not say,
	// empty when the model cannot reason.
	Levels []string `json:"levels,omitzero"`
	// Price is what it costs, without what the owner wrote down, or absent when nobody
	// knows.
	Price *ModelPrice `json:"price,omitempty"`
	// Window is how many tokens it can read, or 0 when the provider does not say.
	Window int `json:"-"`
	price  *price
}

// ProviderProblem reports a provider whose model list could not be loaded.
type ProviderProblem struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Error string `json:"error"`
}

// ModelCatalog is the answer of GET /api/ai/models.
type ModelCatalog struct {
	Config   Config            `json:"config"`
	Models   []AvailableModel  `json:"models"`
	Problems []ProviderProblem `json:"problems,omitempty"`
}

// RunRequest is the body of POST /api/ai/runs: one prompt, mostly with the note that it
// is about and the text of that as the user sees it.
type RunRequest struct {
	// ID is chosen by the browser, so a repeated POST starts nothing new.
	ID string `json:"requestId"`
	// DocumentID is the note or folder that the chat or comment belongs to. A chat of
	// its own has none.
	DocumentID string `json:"documentId,omitempty"`
	// PageID is the note that the message is about when that is another one, because the
	// owner has it open beside the chat. BaseRevision, Hash and Text are those of it.
	PageID       string `json:"pageId,omitempty"`
	BaseRevision int64  `json:"baseRevision,omitzero"`
	// Hash is the SHA-256 of Text in hex.
	Hash            string `json:"hash"`
	Text            string `json:"text"`
	Model           string `json:"model,omitempty"`
	ReasoningEffort string `json:"reasoningEffort,omitempty"`
	Prompt          string `json:"prompt"`
	Theme           Theme  `json:"theme,omitempty"`
	// Now is the browser's time with its zone, in RFC 3339.
	Now       string     `json:"now,omitempty"`
	Passages  []Passage  `json:"passages,omitempty"`
	Selection *Selection `json:"selection,omitempty"`
	// Open is the file that the owner looks at while they write the message. It covers the
	// note, or has the page to itself.
	Open *OpenFile `json:"open,omitempty"`
	// Notes and attachments sent along: attached by the app, linked from
	// the note, and added by the user.
	AutoIDs    []string `json:"autoIds,omitempty"`
	LinkIDs    []string `json:"linkIds,omitempty"`
	ContextIDs []string `json:"contextIds,omitempty"`
	// Servers are the names of the MCP servers that the message mentions. The
	// assistant has their tools from the start, and opens others when it needs them.
	Servers []string `json:"servers,omitempty"`
	// Skills are the names of skills explicitly invoked with "/" in this message.
	Skills []string `json:"skills,omitempty"`
	// ThreadID makes the run a reply in a comment thread. Otherwise it is a
	// turn of the chat ConversationID, or of a new chat.
	ThreadID       string `json:"threadId,omitempty"`
	ConversationID string `json:"conversationId,omitempty"`
	// Picture tells that the passage of the comment is a picture, which the assistant
	// then sees and can change.
	Picture *CommentPicture `json:"picture,omitempty"`
	// NewPicture makes the run paint one picture into the note, as the prompt describes
	// it. It belongs to no chat then.
	NewPicture *NewPicture `json:"newPicture,omitempty"`
	// After is the request whose answer this message follows, in a chat with several
	// versions of a message. It is empty for another version of the first one, and
	// absent for a message at the end of the chat.
	After *string `json:"after,omitzero"`
	// Joined are the messages that waited for an answer and that this one is made of,
	// itself first. Only a message that waited has it, also when it was the only one.
	Joined []string `json:"joined,omitempty"`
}

// NewPicture is where a picture that a run makes goes in the text, and how it looks.
type NewPicture struct {
	// Format is what the image model reads after the prompt, such as the shape.
	Format string `json:"format,omitempty"`
	// The link to the picture takes the place of the text between these offsets, with
	// Before and After around it.
	From   int    `json:"from"`
	To     int    `json:"to"`
	Before string `json:"before,omitempty"`
	After  string `json:"after,omitempty"`
}

// CommentPicture is a saved PNG or JPEG that a comment is about.
type CommentPicture struct {
	ID string `json:"id"`
	// Hash is that of the content that the browser saw.
	Hash string `json:"hash"`
	// Marks are drawn on it already. A comment can ask to move or delete them.
	Marks []PlacedMark `json:"marks,omitempty"`
}

// Theme is how the app looks to the owner.
type Theme string

const (
	ThemeLight Theme = "light"
	ThemeDark  Theme = "dark"
)

// Selection is the part of the note a prompt is about.
type Selection struct {
	From  int    `json:"from"`
	To    int    `json:"to"`
	Quote string `json:"quote"`
}

// A Passage is a part of the note or of a file that the owner points at. In the prompt
// it is @quote:ID, or @image:ID for what is seen rather than read. Each of the two has
// numbers of its own, which are the same in the whole chat. It goes along also when the
// prompt does not name it. Offsets count UTF-16 units in the Markdown of its note, so
// repeated words can be edited independently.
type Passage struct {
	ID int `json:"id"`
	// Image tells that it is a picture, a detail of a page or a picture, or shapes of a
	// canvas. Without words it always is one.
	Image bool   `json:"image,omitzero"`
	From  int    `json:"from"`
	To    int    `json:"to"`
	Quote string `json:"quote"`
	// Note is the ID of the note that the words are from, when that is another one than the
	// note of the chat.
	Note string `json:"note,omitempty"`
	// File is the ID of the file that the part is from, such as a PDF, instead of a
	// note. It has no offsets then, and maybe a page. A picture without a frame is meant
	// as a whole.
	File string `json:"file,omitempty"`
	Page int    `json:"page,omitzero"`
	// Place tells where in the file the words are if that is no page, such as a cell.
	Place string `json:"place,omitempty"`
	// Frame is a detail of the page or the picture. It has no words.
	Frame Frame `json:"frame,omitzero"`
}

// Frame is an area of a page or a picture as it is shown, in percent of it from the top
// left corner.
type Frame struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// OpenFile is a file of a note that the owner looks at, such as a canvas or a PDF.
type OpenFile struct {
	ID string `json:"id"`
	// Page is the one of a PDF that shows.
	Page int `json:"page,omitzero"`
	// Selected is what is picked there, such as a cell of a table or the IDs of shapes.
	Selected string `json:"selected,omitempty"`
}

// RunStarted is the answer of POST /api/ai/runs.
type RunStarted struct {
	ID string `json:"id"`
	// Sent are the messages that the run answers, if the server has started it itself
	// because no browser did. The note can have been another one then, so only watch it.
	// What is not in here still waits.
	Sent []string `json:"sent,omitempty"`
}

// Addition is what the owner adds to a message while the assistant works on it.
type Addition struct {
	ID     string `json:"id"`
	Prompt string `json:"prompt"`
}

// RunMessage is the message of a run with everything that was added to it.
type RunMessage struct {
	Prompt string `json:"prompt"`
	// Added are the IDs of the additions in it.
	Added []string `json:"added"`
}

// RunInfo is a run that goes on, or one that failed that can go on
// from there. GET /api/ai/runs lists them, POST …/continue lets one go on, and DELETE
// removes one.
type RunInfo struct {
	ID             string    `json:"id"`
	DocumentID     string    `json:"documentId,omitempty"`
	PageID         string    `json:"pageId,omitempty"`
	ThreadID       string    `json:"threadId,omitempty"`
	ConversationID string    `json:"conversationId,omitempty"`
	Prompt         string    `json:"prompt"`
	Passages       []Passage `json:"passages,omitempty"`
	Open           *OpenFile `json:"open,omitempty"`
	// NewPicture tells that it only makes a picture for the note.
	NewPicture bool      `json:"newPicture,omitzero"`
	After      *string   `json:"after,omitzero"` // as in the RunRequest
	Joined     []string  `json:"joined,omitempty"`
	At         time.Time `json:"at"`
	Error      string    `json:"error,omitempty"`
}

// ChangesClaim is the body of POST /api/ai/runs/{id}/changes, about what a
// finished run changed. A browser that shows the note or the chat takes the changes and
// makes them itself. Without By, the server saves them.
type ChangesClaim struct {
	// By names the browser, so that it can ask again when the answer got lost.
	By string `json:"by,omitempty"`
	// Watching only waits until another browser or the server has saved them.
	Watching bool `json:"watching,omitzero"`
	// Back gives the changes that By took to the server, because the page that wanted to make
	// them was closed. Everything that it stored has to be on the server by then.
	Back bool `json:"back,omitzero"`
	// Begun comes with Back when that page can have made some of them.
	Begun bool `json:"begun,omitzero"`
}

// ChangesSaved is the answer to a ChangesClaim.
type ChangesSaved struct {
	// Taken tells that the browser has to make the changes now.
	Taken   bool    `json:"taken,omitzero"`
	Outcome Outcome `json:"outcome,omitempty"`
	Error   string  `json:"error,omitempty"`
}

// RunEvent is one message of GET /api/ai/runs/{id}/events. The last one
// has Done set and carries the reply or the error.
type RunEvent struct {
	Actions  []VaultAction `json:"actions,omitempty"`
	Delta    string        `json:"delta,omitempty"`
	Progress string        `json:"progress,omitempty"`
	// Answered comes with progress after the answer, which stays on the screen. Text
	// before any other progress was no answer yet.
	Answered bool           `json:"answered,omitzero"`
	Error    string         `json:"error,omitempty"`
	Done     bool           `json:"done,omitzero"`
	Reply    string         `json:"reply,omitempty"`
	Edits    []ProposedEdit `json:"edits,omitempty"`
	// Restarted comes when the server started again since the last event. What came
	// before counts no more, and all events of the run follow.
	Restarted bool `json:"restarted,omitzero"`
	// Gone comes when the server doesn't have the run, in a stream with several.
	Gone bool `json:"gone,omitzero"`
	// Compacted comes when the chat was too long and older messages got a summary.
	Compacted *Compacted `json:"compacted,omitempty"`
	// Canvas asks the browser to look at a canvas. The run waits for its answer.
	Canvas *tools.CanvasCall `json:"canvas,omitempty"`
	// Ask wants the owner to allow a call to an MCP server. The run waits.
	Ask *ServerQuestion `json:"ask,omitempty"`
	// Question is one of the assistant to the owner. The run waits for the answer.
	Question *OwnerQuestion `json:"question,omitempty"`
	// Message is the whole message, after the owner added to it.
	Message *RunMessage `json:"message,omitempty"`
	// Did tells what the assistant has just done.
	Did *Activity `json:"did,omitempty"`
	// Activity is all of that, with the last event.
	Activity []Activity `json:"activity,omitempty"`
	// Tasks are the paths of the scheduled tasks that the answer writes or
	// changes. If the owner wants to be asked first, they turn them on.
	Tasks []string `json:"tasks,omitempty"`
	// Remembered are the lines of memory that the answer saved or forgot.
	Remembered []Remembered `json:"remembered,omitempty"`
	// Sources are what the answer cites with words from it, in their order.
	Sources []Source `json:"sources,omitempty"`
	// Cost is what the models did for the answer.
	Cost []ModelCost `json:"cost,omitempty"`
	// SoFar is what the chat cost with this answer.
	SoFar *ChatCost `json:"soFar,omitzero"`
	// ContextUsed is how many tokens the model's context held after this answer.
	ContextUsed int `json:"contextUsed,omitzero"`
	// ContextLimit is how many tokens fit before Folio compacts the chat.
	ContextLimit int `json:"contextLimit,omitzero"`
	// UI are browser-side actions to run once the answer finishes (open a note or
	// file, change layout/preferences, open Find, export a PDF).
	UI []UIAction `json:"ui,omitempty"`
}

// UIAction is a browser-only action requested by control_app. It changes nothing
// in the vault and runs only in the browser showing the chat.
type UIAction struct {
	EntryID        string  `json:"entryId,omitempty"`
	Path           string  `json:"path,omitempty"`
	Folder         bool    `json:"folder,omitzero"`
	Heading        string  `json:"heading,omitempty"`
	Line           int     `json:"line,omitzero"`
	Quote          string  `json:"quote,omitempty"`
	From           *int    `json:"from,omitempty"`
	To             *int    `json:"to,omitempty"`
	Page           int     `json:"page,omitzero"`
	Place          string  `json:"place,omitempty"`
	Comment        string  `json:"comment,omitempty"`
	Chat           string  `json:"chat,omitempty"`
	ChatDocumentID string  `json:"chatDocumentId,omitempty"`
	ChatFolder     bool    `json:"chatFolder,omitzero"`
	Dialog         string  `json:"dialog,omitempty"`
	Section        string  `json:"section,omitempty"`
	Find           *string `json:"find,omitempty"`
	ExportPDF      bool    `json:"exportPdf,omitzero"`
	Source         *bool   `json:"source,omitempty"`
	Sidebar        *bool   `json:"sidebar,omitempty"`
	Outline        *bool   `json:"outline,omitempty"`
	Panel          string  `json:"panel,omitempty"`
	ChatPlace      string  `json:"chatPlace,omitempty"`
	Theme          string  `json:"theme,omitempty"`
	FontSize       *int    `json:"fontSize,omitempty"`
	ContentWidth   string  `json:"contentWidth,omitempty"`
	RevealMarkup   *bool   `json:"revealMarkup,omitempty"`
	Invisibles     *bool   `json:"invisibles,omitempty"`
	Spelling       *bool   `json:"spelling,omitempty"`
	NoteSpelling   *bool   `json:"noteSpelling,omitempty"`
}

// SourceCheck tells whether the words of a source are there.
type SourceCheck string

const (
	SourceCheckFound   SourceCheck = "found"
	SourceCheckMissing SourceCheck = "missing"
	// The page could not be read.
	SourceCheckUnread SourceCheck = "unread"
	// The quoted words are in the source, but the decision model judged they do not
	// support the surrounding claim.
	SourceCheckUnsupported SourceCheck = "unsupported"
)

// Source is a page or a note that an answer cites. In the answer it is a link with
// the quote as its title.
type Source struct {
	URL   string      `json:"url"`
	Quote string      `json:"quote"`
	Check SourceCheck `json:"check"`
	// Title is that of the page, or the path of the note.
	Title string `json:"title,omitempty"`
	// Page is that of a PDF with these words. The label opens it there.
	Page int `json:"page,omitzero"`
	// Line is the 1-based line of a text file or note with these words. The label opens it there.
	Line int `json:"line,omitzero"`
	// Icon tells that GET /api/ai/icons/{site} has the icon of the site.
	Icon bool `json:"icon,omitzero"`
}

// ServerQuestion asks the owner whether a tool of an MCP server may run.
type ServerQuestion struct {
	// ID is for the answer, PUT /api/ai/runs/{id}/calls/{call}.
	ID     string `json:"id"`
	Server string `json:"server"`
	Tool   string `json:"tool"`
	// Arguments are all that is sent, as indented JSON.
	Arguments string `json:"arguments"`
}

// ServerPermission is the owner's answer to a ServerQuestion.
type ServerPermission struct {
	Allow bool `json:"allow"`
}

// QuestionFieldKind is the input control shown for one field of a question.
type QuestionFieldKind string

const (
	QuestionFieldRadio    QuestionFieldKind = "radio"
	QuestionFieldCheckbox QuestionFieldKind = "checkbox"
	QuestionFieldText     QuestionFieldKind = "text"
	QuestionFieldTextarea QuestionFieldKind = "textarea"
)

// QuestionField is one control inside a structured OwnerQuestion: radio buttons,
// checkboxes, or a text input.
type QuestionField struct {
	ID          string            `json:"id"`
	Label       string            `json:"label"`
	Kind        QuestionFieldKind `json:"kind"`
	Choices     []Choice          `json:"choices,omitempty"`
	Other       bool              `json:"other,omitzero"`
	Placeholder string            `json:"placeholder,omitempty"`
	Value       string            `json:"value,omitempty"`
	Optional    bool              `json:"optional,omitzero"`
}

// OwnerQuestion is something that the assistant wants to know from the owner.
type OwnerQuestion struct {
	// ID is for the answer, PUT /api/ai/runs/{id}/questions/{question}.
	ID   string `json:"id"`
	Text string `json:"question"`
	// Choices are what the owner can take. Without them there is Fields or a View.
	Choices []Choice `json:"choices,omitempty"`
	// Several uses checkboxes so more than one choice can be taken.
	Several bool `json:"several,omitzero"`
	// Other adds an inline "Other" text option to Choices.
	Other bool `json:"other,omitzero"`
	// Fields are 1 to 6 structured controls (radio, checkbox, text, textarea) in one form.
	Fields []QuestionField `json:"fields,omitempty"`
	// View is HTML in which the owner sets the answer.
	View string `json:"view,omitempty"`
}

// Choice is one of several answers to a question.
type Choice struct {
	Label       string `json:"label"`
	Description string `json:"description,omitempty"`
	// View shows in Markdown what the choice means.
	View string `json:"view,omitempty"`
}

// FieldAnswer is the owner's answer for one QuestionField.
type FieldAnswer struct {
	// Chosen are the selected choice labels (one for radio, one or more for checkbox).
	Chosen []string `json:"chosen,omitempty"`
	// Value is typed text for a text/textarea field, or an "Other" entry.
	Value string `json:"value,omitempty"`
}

// OwnerAnswer is what the owner says to an OwnerQuestion.
type OwnerAnswer struct {
	// Chosen are the labels of choices.
	Chosen []string `json:"chosen,omitempty"`
	// Words are their own (from the chat prompt, or "Other" alongside choices).
	Words string `json:"words,omitempty"`
	// Set is what the view of the question says that they set there.
	Set string `json:"set,omitempty"`
	// Fields are the answers keyed by QuestionField.ID.
	Fields map[string]FieldAnswer `json:"fields,omitempty"`
	// Decide leaves it to the assistant.
	Decide bool `json:"decide,omitzero"`
}

// CallStatus is what became of a call to an MCP server.
type CallStatus string

const (
	CallStatusDone     CallStatus = "done"
	CallStatusFailed   CallStatus = "failed"
	CallStatusDeclined CallStatus = "declined"
	// CallStatusUnknown is for a call without an answer. It can have been done.
	CallStatusUnknown CallStatus = "unknown"
)

// ActivityKind is what kind of thing it was, for its icon.
type ActivityKind string

const (
	ActivityKindSearch ActivityKind = "search"
	ActivityKindWeb    ActivityKind = "web"
	ActivityKindRead   ActivityKind = "read"
	ActivityKindWrite  ActivityKind = "write"
	ActivityKindServer ActivityKind = "server"
	// The assistant made a picture.
	ActivityKindPicture ActivityKind = "picture"
	// Another model searched, read or thought for it.
	ActivityKindHelper ActivityKind = "helper"
	// The steps of long work. It is the first of all.
	ActivityKindPlan ActivityKind = "plan"
	// It asked the owner something. Query is the question, and Note the answer.
	ActivityKindQuestion ActivityKind = "question"
	// The assistant ran code in the computation sandbox.
	ActivityKindCode ActivityKind = "code"
	// The assistant loaded or used a skill from the Skills folder.
	ActivityKindSkill ActivityKind = "skill"
	// The assistant controlled the Folio app UI (opened a note, changed view, etc.).
	ActivityKindApp ActivityKind = "app"
	// The assistant screened or classified items with the decision model.
	ActivityKindDecision ActivityKind = "decision"
)

// Activity is one thing that the assistant did for an answer. The owner reads it like
// this: Searched the web for “slow films”, 8 results.
type Activity struct {
	Kind  ActivityKind `json:"kind"`
	Text  string       `json:"text"`
	Query string       `json:"query,omitempty"`
	URL   string       `json:"url,omitempty"`
	Path  string       `json:"path,omitempty"`
	// Note is the title of a page, or how much was found.
	Note   string      `json:"note,omitempty"`
	Server *ServerCall `json:"server,omitempty"`
	// Code is a sandboxed Python script that the assistant ran.
	Code *CodeRun `json:"code,omitempty"`
	// Picture is the one that was made. It shows below the answer.
	Picture *Picture `json:"picture,omitempty"`
	// Saved is the ID of a file that came from the web, a server, a ZIP or the sandbox. The cleanup
	// keeps it as long as the chat is there, also when no answer names it.
	Saved string `json:"saved,omitempty"`
	// Did is what a helper did. Query is the title of its task.
	Did []Activity `json:"did,omitempty"`
	// Steps are those of the plan. A newer plan takes its place.
	Steps []PlanStep `json:"steps,omitempty"`
	// Waited is how many seconds the owner took to answer a question.
	Waited int `json:"waited,omitzero"`
	// Changes are what the answer changed in the text of the file at Path. They are
	// there once the answer is done and its changes are made.
	Changes []TextChange `json:"changes,omitempty"`
	// Screen summarizes a bulk decision screening call for collapsible display.
	Screen *ScreenSummary `json:"screen,omitempty"`

	file string // ID of the one whose text the call changed
}

// ScreenSummary lists the matched and non-matched items from a screen_items call.
type ScreenSummary struct {
	MatchedLabel string   `json:"matchedLabel,omitempty"`
	OtherLabel   string   `json:"otherLabel,omitempty"`
	Matched      []string `json:"matched,omitempty"`
	Other        []string `json:"other,omitempty"`
	MatchedMore  int      `json:"matchedMore,omitzero"`
	OtherMore    int      `json:"otherMore,omitzero"`
}

// CodeRun is one execution in the computation sandbox, kept so the owner can audit
// the exact code, inputs and output behind a calculation.
type CodeRun struct {
	Code       string   `json:"code"`
	Files      []string `json:"files,omitempty"`
	Stdout     string   `json:"stdout,omitempty"`
	Stderr     string   `json:"stderr,omitempty"`
	ExitCode   int      `json:"exitCode,omitzero"`
	TimedOut   bool     `json:"timedOut,omitzero"`
	DurationMS int      `json:"durationMs,omitzero"`
}

// TextChange is a passage before and after an answer, in whole lines.
type TextChange struct {
	Before string `json:"before"`
	After  string `json:"after"`
}

// PlanStep is one part of long work.
type PlanStep struct {
	Text   string     `json:"step"`
	Status StepStatus `json:"status"`
}

// StepStatus tells how far a step is.
type StepStatus string

const (
	StepStatusOpen StepStatus = "pending"
	StepStatusNow  StepStatus = "in_progress"
	StepStatusDone StepStatus = "completed"
)

// Picture is the file of a picture, with its size as it was made.
type Picture struct {
	ID     string `json:"id"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
}

// ServerCall is a call to an MCP server that an answer is based on.
type ServerCall struct {
	Server string `json:"server"`
	Tool   string `json:"tool"`
	// Arguments are what was sent, shortened when they are long.
	Arguments string     `json:"arguments"`
	Status    CallStatus `json:"status"`
}

// ProposedEdit replaces a range of the note the run was started with. The
// browser applies it only while Expected is still there. With a Layout the text
// stays, and the block around it gets another size: its range is then one in the text
// with all other edits of the answer. With Draw the browser draws on the picture there,
// and links the result.
type ProposedEdit struct {
	Layout      *vault.BlockLayout `json:"layout,omitempty"`
	Size        *vault.KeptSize    `json:"size,omitempty"`
	Draw        *Drawing           `json:"draw,omitempty"`
	From        int                `json:"from"`
	To          int                `json:"to"`
	Expected    string             `json:"expected"`
	Replacement string             `json:"replacement"`
}

// ChangeKind is what a VaultAction does.
type ChangeKind string

const (
	ChangeKindEdit         ChangeKind = "edit"
	ChangeKindMove         ChangeKind = "move"
	ChangeKindIcon         ChangeKind = "icon"
	ChangeKindCreateNote   ChangeKind = "create_note"
	ChangeKindCreateFolder ChangeKind = "create_folder"
	ChangeKindCopy         ChangeKind = "copy"
	ChangeKindTrash        ChangeKind = "trash"
	ChangeKindRestore      ChangeKind = "restore"
	ChangeKindCreateFile   ChangeKind = "create_file"
	ChangeKindEditFile     ChangeKind = "edit_file"
	ChangeKindEditCanvas   ChangeKind = "edit_canvas"
	ChangeKindCreateCanvas ChangeKind = "create_canvas"
	ChangeKindThread       ChangeKind = "thread"
	ChangeKindDeleteThread ChangeKind = "delete_thread"
	ChangeKindFold         ChangeKind = "fold"
	ChangeKindResize       ChangeKind = "resize"
	ChangeKindSpelling     ChangeKind = "spelling"
)

// VaultAction is a change that a run proposes, other than in the open note. It
// was checked against the vault. The browser makes them one after the other.
type VaultAction struct {
	Kind ChangeKind `json:"kind"`
	// Path is where the file is when its turn comes.
	Path string `json:"path"`
	// Entry is the file as it was when the run looked at it, or absent for one
	// that an action before makes. A copy, and a canvas that is one, start from it.
	Entry *vault.Entry `json:"entry,omitempty"`
	// To is where a move goes.
	To string `json:"to,omitempty"`
	// Picture is a PNG that a note gets as its icon. Without it, the note loses the one
	// that it has.
	Picture []byte `json:"picture,omitempty" tstype:"string"`
	// Text is the Markdown of a new note, or what is in a new text file such as a sheet.
	Text   *string            `json:"text,omitzero"`
	Edits  []ProposedEdit     `json:"edits,omitempty"`
	Canvas []tools.CanvasEdit `json:"canvas,omitempty"`
	// Revision is an older version of an attachment. A restore goes back to it, and
	// without it takes the file out of the trash. The changes of a canvas and a copy
	// start from it, and without it from the newest version.
	Revision int64 `json:"revision,omitzero"`
	// Thread is a discussion as it should be. Anchored tells that it is new or on
	// another passage than before.
	Thread   *vault.Thread `json:"thread,omitempty"`
	Anchored bool          `json:"anchored,omitzero"`
	// Folds are the sections of a note to collapse or open.
	Folds []vault.Fold `json:"folds,omitempty"`
	// Sizes are the chosen block sizes of a note.
	Sizes []vault.KeptSize `json:"sizes,omitempty"`
	// Spelling turns spell check on or off for a note (when Path/Entry is set) or globally.
	Spelling *bool `json:"spelling,omitempty"`
}

// Outcome is what became of the changes a run proposed.
type Outcome string

const (
	OutcomeApplied Outcome = "applied"
	OutcomeSkipped Outcome = "skipped"
	OutcomePartial Outcome = "partial"
	// OutcomePending means that nobody has said yet what became of them.
	OutcomePending Outcome = "pending"
)

// EditOutcome is the body and the answer of PUT /api/ai/runs/{id}/outcome:
// what the browser did with the proposed changes of a run. It is never pending.
type EditOutcome struct {
	Outcome Outcome `json:"outcome"`
}

// ChatMessage is one side of a turn in a note's chat.
type ChatMessage struct {
	vault.Message `tstype:",extends"`
	// PageID is the note that a message of the owner was about, if that is not the one of
	// the chat.
	PageID   string    `json:"pageId,omitempty"`
	Passages []Passage `json:"passages,omitempty"`
	// Summary is what the assistant remembers of the chat up to this answer, once
	// that was compacted. It gets the messages after it as they are.
	Summary string `json:"summary,omitempty"`
	// After is the answer that a message of the owner follows, if that is not the one
	// before it in the list. It is empty for another version of the first message.
	// Messages that follow the same one are versions, of which a chat shows one.
	After *string `json:"after,omitzero"`
	// Joined are the messages that a message of the owner was made of, if several waited.
	Joined []string `json:"joined,omitempty"`
	// Activity is what the assistant did for an answer.
	Activity []Activity `json:"activity,omitempty"`
	// Tasks are the paths of the scheduled tasks that the answer wrote or changed.
	Tasks []string `json:"tasks,omitempty"`
	// Remembered are the lines of memory that the answer saved, as they are now, and
	// those that it forgot. One that is gone since then is not there.
	Remembered []Remembered `json:"remembered,omitempty"`
	// Sources are what the answer cites with words from it, in their order.
	Sources []Source `json:"sources,omitempty"`
	// Cost is what the models did for an answer.
	Cost []ModelCost `json:"cost,omitempty"`
	// SoFar is what the chat cost with this answer.
	SoFar *ChatCost `json:"soFar,omitzero"`
	// ContextUsed is how many tokens the model's context held after this answer.
	ContextUsed int `json:"contextUsed,omitzero"`
	// ContextLimit is how many tokens fit before Folio compacts the chat.
	ContextLimit int `json:"contextLimit,omitzero"`
}

// Personal is what the assistant has of the owner for every message.
// GET /api/ai/personal
type Personal struct {
	// Instructions are what it always follows.
	Instructions string `json:"instructions"`
	// Remember lets it save what it learns in chats.
	Remember bool `json:"remember"`
	// AskFirst makes it ask before an MCP server may change something, and leaves it
	// to the owner to turn on the tasks that it schedules.
	AskFirst bool `json:"askFirst"`
	// LogCalls saves full requests and responses to AI providers for debugging.
	LogCalls bool `json:"logCalls"`
	// Memories are what it remembers, the oldest first.
	Memories []Memory `json:"memories"`
}

// PersonalChange is the body of PUT /api/ai/personal. What is left out stays.
type PersonalChange struct {
	Instructions *string `json:"instructions,omitempty"`
	Remember     *bool   `json:"remember,omitempty"`
	AskFirst     *bool   `json:"askFirst,omitempty"`
	LogCalls     *bool   `json:"logCalls,omitempty"`
}

// Memory is one fact about the owner.
type Memory struct {
	ID string `json:"id"`
	// Text is a short line, which goes along with each message.
	Text string `json:"text"`
	// Details are a longer text to that. The assistant opens it when it needs it.
	Details string `json:"details,omitempty"`
	// At is when it was saved or changed last.
	At time.Time `json:"at"`
}

// MemoryText is the body of PUT /api/ai/memories/{id}.
type MemoryText struct {
	Text string `json:"text"`
	// Details that are left out stay as they are.
	Details *string `json:"details,omitempty"`
}

// Remembered is a line of memory that an answer saved or changed, or that it forgot.
type Remembered struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Details   string `json:"details,omitempty"`
	Forgotten bool   `json:"forgotten,omitzero"`
}

// Compacted tells that a summary took the place of the messages up to an answer.
type Compacted struct {
	MessageID    string      `json:"messageId"`
	Summary      string      `json:"summary"`
	ContextUsed  int         `json:"contextUsed,omitzero"`
	ContextLimit int         `json:"contextLimit,omitzero"`
	Cost         []ModelCost `json:"cost,omitempty"`
	SoFar        *ChatCost   `json:"soFar,omitempty"`
}

// CompactChatRequest is the body of POST /api/ai/chats/{id}/compact.
type CompactChatRequest struct {
	// Focus is an optional short instruction telling the summary what to preserve.
	Focus string `json:"focus,omitempty"`
	// After is the answer ID (or request ID) ending the shown version of the chat.
	// Empty compacts up to the latest turn.
	After           string `json:"after,omitempty"`
	Model           string `json:"model,omitempty"`
	ReasoningEffort string `json:"reasoningEffort,omitempty"`
}

// HandoffChatRequest is the body of POST /api/ai/chats/{id}/handoff.
type HandoffChatRequest struct {
	// Focus is an optional short instruction telling the handoff brief what to emphasize.
	Focus           string `json:"focus,omitempty"`
	After           string `json:"after,omitempty"`
	Model           string `json:"model,omitempty"`
	ReasoningEffort string `json:"reasoningEffort,omitempty"`
}

// HandoffChatResult is the answer of POST /api/ai/chats/{id}/handoff:
// a new chat seeded with a distilled brief from the original conversation.
type HandoffChatResult struct {
	Conversation Conversation `json:"conversation"`
	DocumentID   string       `json:"documentId,omitempty"`
	Folder       bool         `json:"folder,omitzero"`
}

// Conversation is one chat. GET /api/files/{id}/chat lists those of a note, and
// GET /api/ai/chats/{id} has one that stands for itself.
type Conversation struct {
	ID string `json:"id"`
	// Title is its name, once it has one. Otherwise its first message stands for it.
	Title    string        `json:"title,omitempty"`
	Messages []ChatMessage `json:"messages"`
}

// ChatInfo is a chat in the list of all chats.
type ChatInfo struct {
	ID string `json:"id"`
	// Title is its name, or the start of its first message.
	Title string `json:"title"`
	// DocumentID is the note or folder that it belongs to, if it does.
	DocumentID string `json:"documentId,omitempty"`
	// Folder tells that DocumentID is a folder rather than a note.
	Folder bool `json:"folder,omitzero"`
	// At is the time of the last answer, or of the message that is on its way.
	At      time.Time `json:"at"`
	Running bool      `json:"running,omitzero"`
	// Asks tells that the assistant waits there for the owner.
	Asks bool `json:"asks,omitzero"`
	// Unanswered tells that its first answer is not there yet. It can't get a name then.
	Unanswered bool `json:"unanswered,omitzero"`
	// Excerpt is what a search found in its messages, if the name doesn't have it.
	Excerpt string `json:"excerpt,omitempty"`
}

// ChatList is the answer of GET /api/ai/chats.
type ChatList struct {
	Chats []ChatInfo `json:"chats"`
	// More tells that there are others after these.
	More bool `json:"more,omitzero"`
}

// ChatTitle is the body of PUT /api/ai/chats/{id}. An empty one takes the name away.
type ChatTitle struct {
	Title string `json:"title"`
}

// AnswerEdits are what answers to comments changed in the text of a note, by the ID
// of the answer. GET /api/files/{id}/chat/edits lists them. An answer in a chat has
// them in its Activity.
type AnswerEdits map[string][]ProposedEdit

// AnswerActivity is what the assistant did for its answers to comments, by the ID of
// the answer. GET /api/files/{id}/chat/activity lists it. The comment itself keeps only
// text. An answer in a chat comes with its Activity.
type AnswerActivity map[string][]Activity

// ImageRequest is the body of POST /api/ai/images, which answers with the
// picture itself.
type ImageRequest struct {
	Model  string `json:"model,omitempty"`
	Prompt string `json:"prompt"`
}

// Remark is one thing said in a discussion.
type Remark struct {
	Author string `json:"author"`
	Text   string `json:"text"`
}

// Point is a place on a picture. Both sides run from 0 to 1000.
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// MarkKind is one of the drawing tools in the editor.
type MarkKind string

const (
	MarkKindLine        MarkKind = "line"
	MarkKindArrow       MarkKind = "arrow"
	MarkKindRect        MarkKind = "rect"
	MarkKindEllipse     MarkKind = "ellipse"
	MarkKindPen         MarkKind = "pen"
	MarkKindHighlighter MarkKind = "highlighter"
	MarkKindText        MarkKind = "text"
)

// MarkColor is one of the editor's drawing colors by its name, or any other as a code
// such as #1d7874.
type MarkColor string

const (
	MarkColorRed    MarkColor = "red"
	MarkColorOrange MarkColor = "orange"
	MarkColorYellow MarkColor = "yellow"
	MarkColorGreen  MarkColor = "green"
	MarkColorBlue   MarkColor = "blue"
	MarkColorPurple MarkColor = "purple"
	MarkColorBlack  MarkColor = "black"
	MarkColorWhite  MarkColor = "white"
)

// MarkSize is a width of the editor's drawing tools, or the size of a text.
type MarkSize string

const (
	MarkSizeThin   MarkSize = "thin"
	MarkSizeMedium MarkSize = "medium"
	MarkSizeThick  MarkSize = "thick"
)

// Mark is something to draw on a picture. The browser picks the color and
// size that are left out.
type Mark struct {
	Kind   MarkKind  `json:"kind"`
	Color  MarkColor `json:"color,omitzero" tstype:"string"`
	Size   MarkSize  `json:"size,omitzero"`
	Points []Point   `json:"points"`
	Text   string    `json:"text,omitzero"`
}

// Drawing adds marks to a picture and removes earlier ones by their ID.
type Drawing struct {
	Marks  []Mark `json:"marks"`
	Remove []int  `json:"remove,omitzero"`
}

// A mark that is already on the picture, by its bounding box.
type PlacedMark struct {
	ID   int      `json:"id"`
	Kind MarkKind `json:"kind"`
	// Color is empty when it has neither a name nor a code.
	Color MarkColor `json:"color" tstype:"string"`
	From  Point     `json:"from"`
	To    Point     `json:"to"`
	Text  string    `json:"text,omitzero"`
}

// Transcript is the answer of POST /api/ai/transcripts, which takes the sound as
// the file of a form.
type Transcript struct {
	Text string `json:"text"`
}

// EmojiRequest is the body of POST /api/ai/emoji.
type EmojiRequest struct {
	Query string `json:"query"`
}

// EmojiSuggestions is its answer, best first.
type EmojiSuggestions struct {
	Emoji []string `json:"emoji"`
}

// WordsRequest is the body of POST /api/ai/words: the text around the caret of a note.
type WordsRequest struct {
	Title  string `json:"title"`
	Before string `json:"before"`
	After  string `json:"after"`
}

// NextWords is its answer: what can stand at the caret, with the space in front of it,
// or nothing.
type NextWords struct {
	Words string `json:"words"`
}

// Task is an automation with a schedule, as its note and the server have it.
type Task struct {
	// ID is that of the note.
	ID   string `json:"id"`
	Path string `json:"path"`
	// Hash is that of the note that all of this was read from.
	Hash string `json:"hash"`
	// Schedule is as it is written, and When in the words of the app. When is
	// empty if Folio can't read it.
	Schedule string `json:"schedule"`
	When     string `json:"when,omitempty"`
	// Writes is the page or folder that a run may change. New tells that the first
	// run makes it.
	Writes  string   `json:"writes"`
	New     bool     `json:"new,omitzero"`
	Servers []string `json:"servers,omitempty"`
	// Problem tells the owner what keeps the task from running as it is written.
	Problem string `json:"problem,omitempty"`
	// On is the owner's switch. A task that is on can still be paused.
	On     bool      `json:"on"`
	Paused TaskPause `json:"paused,omitempty"`
	// Known tells that the owner agreed to it as it is, now or before they turned
	// it off.
	Known bool `json:"known,omitzero"`
	// Allow are the tools that a run may use although they can change something.
	Allow   []ServerTool `json:"allow,omitempty"`
	Running bool         `json:"running,omitzero"`
	// Next is when it runs again.
	Next time.Time   `json:"next,omitzero"`
	Last *TaskResult `json:"last,omitempty"`
}

// TaskPause is why a task that is turned on doesn't run.
type TaskPause string

const (
	// Someone other than the owner changed what they had agreed to.
	TaskPauseChanged TaskPause = "changed"
	// Someone else changed a project note that it follows.
	TaskPauseProject TaskPause = "project"
	// Someone else changed the instructions in the note that it writes to.
	TaskPauseNote TaskPause = "note"
	// Something other than the owner changed a skill that the task can follow.
	TaskPauseSkill TaskPause = "skill"
	// It failed several times in a row.
	TaskPauseFailed TaskPause = "failed"
)

// TaskResult is how the last run of a task went.
type TaskResult struct {
	At     time.Time `json:"at"`
	Failed bool      `json:"failed,omitzero"`
	// Text is what the assistant says about the run, or what went wrong.
	Text string `json:"text"`
	// Pages are the IDs of the notes that the run made or changed.
	Pages []string     `json:"pages,omitempty"`
	Calls []ServerCall `json:"calls,omitempty"`
}

// ServerTool is a tool of an MCP server.
type ServerTool struct {
	Server      string `json:"server"`
	Tool        string `json:"tool"`
	Description string `json:"description,omitempty"`
}

// TaskList is the answer of GET /api/ai/tasks.
type TaskList struct {
	Tasks []Task `json:"tasks"`
	// Now is the time on the clock that the schedules are for, and Zone its name.
	Now  time.Time `json:"now"`
	Zone string    `json:"zone"`
	// AskFirst is what the owner wants of the assistant: see Personal. Without it, a
	// run can use all servers and all of their tools.
	AskFirst bool `json:"askFirst,omitzero"`
}

// TaskSwitch is the body of PUT /api/ai/tasks/{id}: the owner turns a task on or
// off.
type TaskSwitch struct {
	On bool `json:"on"`
	// Hash is that of the note as the owner sees it. They agree to nothing else.
	Hash  string       `json:"hash,omitempty"`
	Allow []ServerTool `json:"allow,omitempty"`
}

// TaskTools is the answer of GET /api/ai/tasks/{id}/tools: what the servers of a
// task offer that can change something, for the owner to choose from.
type TaskTools struct {
	Tools []ServerTool `json:"tools"`
	// Problems are why a server could not be asked, by its name.
	Problems map[string]string `json:"problems,omitempty"`
}
