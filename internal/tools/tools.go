// Package tools has everything an AI can do in the workspace. The assistant in
// the app (internal/ai) and the agents that connect over MCP (internal/bridge)
// get the same tools from here, with the same names, descriptions and results.
//
//   - tools.go lists the tools and runs a call
//   - files.go is the vault as the caller may see it
//   - change.go is where the callers differ: MCP saves a change at once, and the
//     assistant keeps it for the owner's browser
//   - guide.go explains how to work with Folio, in topics that a model loads
//   - help.go has the user docs, for questions of the owner about Folio
//   - the other files hold the tools, grouped by what they work on
//
// A tool that only one side can have is defined there. contributing/tools.md lists these
// exceptions with the reason, and a test in cmd/workspace holds us to the list.
package tools

import (
	"bytes"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"slices"
	"time"

	"github.com/google/jsonschema-go/jsonschema"

	"folio/internal/pdf"
	"folio/internal/sheet"
	"folio/internal/vault"
)

// Shared are the tools of both sides, in the order that a model sees them.
var Shared = []Tool{
	// How to work with Folio: guide.go for the model, and help.go for the owner
	guide, help,
	// Looking around: find.go, and grep.go inside of files
	list, search, grep, listTags, lookup, read, outline, backlinks, outboundLinks, history, listTrash,
	// Templates and skills: templates.go, skills.go
	listTemplates, fillTemplate, useSkill,
	// Changing files: edit.go, and icon.go for icons
	createNote, createFolder, patchNote, writeNote, attachFile, moveEntry, setIcon, duplicateFile, trash, restore, restoreVersion,
	// What is collapsed in notes, block sizes and spell check: folds.go, resize.go, spelling.go
	foldSections, resizeBlock, setSpelling,
	// Attachments and canvases: asset.go and canvas.go
	readAsset, readCanvas, editCanvas,
	// Spreadsheets, which read_asset reads: sheet.go
	editSheet,
	// Discussions: threads.go
	listThreads, createThread, reply, resolve, reopen, reanchorThread, deleteThread,
	// The public web: web.go, papers.go and download.go
	webSearch, searchPapers, openURL, download,
}

// For are the shared tools that work with this access to the web.
func For(web *WebAccess) []Tool {
	return slices.DeleteFunc(slices.Clone(Shared), func(t Tool) bool {
		return t.Name == webSearch.Name && !web.SearchEnabled() || t.Name == searchPapers.Name && !web.PapersEnabled()
	})
}

// Scope is what a caller needs to use a tool. One does not imply another.
type Scope string

const (
	Read    Scope = "read"
	Comment Scope = "comment"
	Write   Scope = "write"
	Web     Scope = "web"
)

// A Tool is something that a model may call.
type Tool struct {
	Name        string
	Description string
	// Activity is what the owner sees while the assistant uses the tool.
	Activity string
	// Did is what the owner reads about it afterwards, before the file, page or words
	// that it was about. A tool without it is not worth telling.
	Did string
	// Needs are the scopes for it, all of them.
	Needs []Scope
	// Changes tells whether the tool changes the vault.
	Changes bool

	schema *jsonschema.Schema
	valid  *jsonschema.Resolved
	run    func(*Call, []byte) (Fields, error)
}

// Fields are the answer to a call.
type Fields map[string]any

// Call is one use of a tool: the vault as its caller may see and change it.
type Call struct {
	Context context.Context
	Files   Files
	Changes Changes
	Web     *WebAccess
	// PDFs reads those of the vault.
	PDFs *pdf.Reader
	// Sheets calculates spreadsheets.
	Sheets *sheet.Engine
	// Search finds pages for a caller that has a search service of its own.
	Search func(context.Context, WebSearch) ([]WebResult, error)
	Limits Limits
	// Now is the owner's time, for the dates in templates.
	Now time.Time
	// Folder is the only one that the caller may use, or empty for all.
	Folder string
	// Home is the default folder for new files when no note is open, without limiting access.
	Home string
	// Since is from when on pages of the web are new enough: a copy that was read after it
	// is used again. Zero means that each page is loaded.
	Since time.Time
	// Attachments is the folder for new ones, or empty for one beside each note.
	Attachments string
	// Author signs the caller's comments.
	Author string
	// Note is the ID of the note that the owner has open, if the caller knows.
	Note string
	// Loaded are the topics of the guide that the caller has already, with "" for
	// the basics, if we know.
	Loaded []string
	// Media are the pictures that the model gets with the answer.
	Media []Media
}

// Limits are how much one answer may hold. Zero means no limit.
type Limits struct {
	// Hits are those of a search.
	Hits int
	// Text is in bytes. Read is the same for a note or a text file that the caller opens,
	// and Page for a web page, which has a usual size.
	Text, Read, Page int
	// Picture is the size in bytes above which a smaller copy is shown.
	Picture int64
	// Raw is how many bytes of a file the caller gets in Base64. Zero means none:
	// a model can't read them, but a program that calls the tools can.
	Raw int64
	// File is the size in bytes of the largest that may be saved.
	File int64
	// Brief names files by path alone, for a caller that needs no revisions.
	Brief bool
}

// Media is something for the model to look at.
type Media struct {
	Path, Type string
	Data       []byte
}

// A Problem is something that the model can correct, such as a path that does
// not exist. It gets the code and the message as the answer to its call. Any
// other error is a fault of the workspace.
type Problem struct {
	Code    string
	Message string
	Details Fields
}

func (p *Problem) Error() string { return p.Message }

// Fields is the problem as an answer.
func (p *Problem) Fields() Fields {
	out := Fields{"code": p.Code, "message": p.Message}
	for name, value := range p.Details {
		out[name] = value
	}
	return out
}

func problem(code, message string) error { return &Problem{Code: code, Message: message} }

// AsProblem returns the problem in an error, if the model can correct it.
func AsProblem(err error) (*Problem, bool) { return errors.AsType[*Problem](err) }

// Define makes a tool whose arguments are the fields of a struct. Their JSON
// Schema comes from its tags.
func Define[In any](t Tool, run func(*Call, In) (Fields, error)) Tool {
	schema, err := jsonschema.For[In](nil)
	if err != nil {
		panic(t.Name + ": " + err.Error())
	}
	plain(schema)
	return DefineWith(t, schema, run)
}

// DefineWith makes a tool with a schema that says more than the struct can.
func DefineWith[In any](t Tool, schema *jsonschema.Schema, run func(*Call, In) (Fields, error)) Tool {
	valid, err := schema.Resolve(nil)
	if err != nil {
		panic(t.Name + ": " + err.Error())
	}
	t.schema, t.valid = schema, valid
	t.run = func(c *Call, raw []byte) (Fields, error) {
		var in In
		if err := json.Unmarshal(raw, &in, json.RejectUnknownMembers(true)); err != nil {
			return nil, invalid(err)
		}
		return run(c, in)
	}
	return t
}

// Go's schemas allow null for slices and pointers. Models have no use for it,
// and not every provider understands a list of types.
func plain(s *jsonschema.Schema) {
	if s == nil {
		return
	}
	if i := slices.Index(s.Types, "null"); i >= 0 && len(s.Types) == 2 {
		s.Type, s.Types = s.Types[1-i], nil
	}
	plain(s.Items)
	for _, property := range s.Properties {
		plain(property)
	}
}

func invalid(err error) error {
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return problem("invalid_arguments", "Nothing was done: the arguments end in the middle. This happens when they are longer than what you can write at once. Make the call again with less text, for example a long note in several steps.")
	}
	return problem("invalid_arguments", "Invalid arguments. "+err.Error())
}

// Schema is the JSON Schema of the arguments, with those that only one side
// needs. The names in required come first.
func (t Tool) Schema(extra map[string]*jsonschema.Schema, required ...string) *jsonschema.Schema {
	s := t.schema.CloneSchemas()
	if len(extra) == 0 {
		return s
	}
	if s.Properties == nil {
		s.Properties = map[string]*jsonschema.Schema{}
	}
	s.PropertyOrder = slices.Clone(s.PropertyOrder)
	for name, property := range extra {
		s.Properties[name] = property
		s.PropertyOrder = append(s.PropertyOrder, name)
	}
	slices.Sort(s.PropertyOrder[len(t.schema.PropertyOrder):])
	s.Required = append(slices.Clone(required), s.Required...)
	return s
}

// Run checks the arguments of a call and answers it.
func (t Tool) Run(c *Call, raw []byte) (Fields, error) {
	if len(bytes.TrimSpace(raw)) == 0 {
		raw = []byte("{}")
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, invalid(err)
	}
	if err := t.valid.Validate(value); err != nil {
		return nil, invalid(err)
	}
	return t.run(c, raw)
}

// Take moves the arguments that only one side has into a struct, and returns
// those of the tool.
func Take(raw []byte, into any, names ...string) ([]byte, error) {
	args := map[string]jsontext.Value{}
	if len(bytes.TrimSpace(raw)) > 0 {
		if err := json.Unmarshal(raw, &args); err != nil {
			return nil, invalid(err)
		}
	}
	taken := map[string]jsontext.Value{}
	for _, name := range names {
		if value, ok := args[name]; ok {
			taken[name] = value
			delete(args, name)
		}
	}
	data, err := json.Marshal(taken)
	if err == nil {
		err = json.Unmarshal(data, into)
	}
	if err != nil {
		return nil, invalid(err)
	}
	return json.Marshal(args)
}

// describe is a file or folder in an answer.
func (c *Call) describe(e vault.Entry) any {
	if !c.Limits.Brief && e.ID != "" {
		return e
	}
	out := Fields{"path": e.Path, "kind": e.Kind}
	if e.Deleted {
		// Several files in the trash can have the same path.
		out["id"] = e.ID
	}
	return out
}

const pageSize = 100

// page is a part of a list under its key, with the offset of the next part.
func page[T any](key string, items []T, offset, size int) (Fields, error) {
	if offset < 0 {
		return nil, problem("invalid_offset", "Pass nextOffset unchanged.")
	}
	items = items[min(offset, len(items)):]
	out := Fields{}
	if len(items) > size {
		items = items[:size]
		out["nextOffset"] = offset + size
	}
	if items == nil {
		items = []T{}
	}
	out[key] = items
	return out, nil
}
