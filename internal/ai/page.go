package ai

import (
	"context"
	"encoding/json/jsontext"
	"fmt"
	"regexp"
	"strings"
)

var searchPage = tool{
	toolSpec: toolSpec{
		Name:        "search_page",
		Description: "Find matching lines in the immutable page or selection only. Returns one snippet per matching line, its 1-based line and the 0-based UTF-8 byteOffset of the first match. Pass next as arguments for more. Use read_page before editing.",
		Parameters: jsontext.Value(`{
  "type":"object","additionalProperties":false,"required":["query"],
  "properties":{
    "query":{"type":"string","minLength":1,"maxLength":256,"description":"Case-sensitive literal by default. Maximum 256 UTF-8 bytes."},
    "regex":{"type":"boolean","description":"Use RE2 on each line without line endings. Use (?i) for case-insensitive matching."},
    "startLine":{"type":"integer","minimum":1},
    "limit":{"type":"integer","minimum":1,"maximum":20}
  }
}`),
	},
	activity: "Checking the current page…",
	offered:  largeTarget,
	lookup:   pageTool((*work).searchPage),
}

var readPage = tool{
	toolSpec: toolSpec{
		Name:        "read_page",
		Description: "Read editable Markdown from the original page or selection only. Lines are 1-based and inclusive. Returns up to 8192 UTF-8 bytes, preserving line endings. Pass next as arguments to continue the requested range.",
		Parameters: jsontext.Value(`{
  "type":"object","additionalProperties":false,"required":["startLine"],
  "properties":{
    "startLine":{"type":"integer","minimum":1},
    "endLine":{"type":"integer","minimum":1,"description":"Defaults to the last line. Specify a narrow range when possible."},
    "byteOffset":{"type":"integer","minimum":0,"description":"Optional UTF-8 byte offset within startLine for very long lines."}
  }
}`),
	},
	activity: "Checking the current page…",
	offered:  largeTarget,
	lookup:   pageTool((*work).readPage),
}

// largeTarget tells that the target is too long to send, so the model reads
// the parts it needs.
func largeTarget(w *work) bool { return w.in.Lines > 0 }

// pageTool counts how often a run reads the page, which has its own limit.
func pageTool[T any](read func(*work, string) (*T, error)) func(*work, context.Context, string) (any, error) {
	return func(w *work, _ context.Context, args string) (any, error) {
		if w.pageCalls++; w.pageCalls > 32 {
			return nil, errCalls
		}
		return read(w, args)
	}
}

// Locate an already checked line without building a per-line index, which can
// be several times larger than a snapshot consisting mostly of newlines.
func lineStart(text string, line int) int {
	at := 0
	for ; line > 1; line-- {
		at += strings.IndexByte(text[at:], '\n') + 1
	}
	return at
}

type pageSearch struct {
	Query     string `json:"query"`
	Regex     bool   `json:"regex,omitzero"`
	StartLine int    `json:"startLine"`
	Limit     int    `json:"limit"`
}

type lineMatch struct {
	Line       int    `json:"line"`
	ByteOffset int    `json:"byteOffset"`
	Snippet    string `json:"snippet"`
}

type searchResult struct {
	Matches []lineMatch `json:"matches"`
	Next    *pageSearch `json:"next,omitempty"`
}

func (w *work) searchPage(args string) (*searchResult, error) {
	q := pageSearch{StartLine: 1, Limit: 20}
	if err := arguments(args, &q); err != nil {
		return nil, err
	}
	if len(q.Query) == 0 || len(q.Query) > 256 || q.Limit < 1 || q.Limit > 20 {
		return nil, mistake("Use a query of 1 to 256 UTF-8 bytes and a limit of 1 to 20.")
	}
	if q.StartLine < 1 || q.StartLine > w.in.Lines {
		return nil, mistake(fmt.Sprintf("The target has lines 1 to %d.", w.in.Lines))
	}
	var re *regexp.Regexp
	if q.Regex {
		var err error
		re, err = regexp.Compile(q.Query)
		if err != nil {
			return nil, mistake("Use RE2 syntax, which has no lookaround or backreferences. " + err.Error())
		}
	}
	result := &searchResult{}
	line := q.StartLine - 1
	for raw := range strings.Lines(w.scope[lineStart(w.scope, q.StartLine):]) {
		line++
		body, terminated := strings.CutSuffix(raw, "\n")
		if terminated {
			body = strings.TrimSuffix(body, "\r")
		}
		var at int
		if re != nil {
			match := re.FindStringIndex(body)
			if match == nil {
				continue
			}
			at = match[0]
		} else {
			at = strings.Index(body, q.Query)
			if at < 0 {
				continue
			}
		}
		if len(result.Matches) == q.Limit {
			q.StartLine = line
			result.Next = &q
			break
		}
		start := at - len(right(body[:at], 96))
		result.Matches = append(result.Matches, lineMatch{Line: line, ByteOffset: at, Snippet: left(body[start:], 352)})
	}
	return result, nil
}

type pageRange struct {
	StartLine  int `json:"startLine"`
	EndLine    int `json:"endLine"`
	ByteOffset int `json:"byteOffset,omitzero"`
}

type pageResult struct {
	StartLine int        `json:"startLine"`
	EndLine   int        `json:"endLine"`
	Editable  *region    `json:"editable"`
	Next      *pageRange `json:"next,omitempty"`
}

func (w *work) readPage(args string) (*pageResult, error) {
	cursor := pageRange{EndLine: w.in.Lines}
	if err := arguments(args, &cursor); err != nil {
		return nil, err
	}
	if cursor.StartLine < 1 || cursor.StartLine > cursor.EndLine || cursor.EndLine > w.in.Lines {
		return nil, mistake(fmt.Sprintf("The target has lines 1 to %d, and startLine cannot follow endLine.", w.in.Lines))
	}
	start := lineStart(w.scope, cursor.StartLine)
	if at := cursor.ByteOffset; at < 0 || at >= len(w.scope)-start || strings.Contains(w.scope[start:start+at], "\n") || !boundary(w.scope, start+at) {
		return nil, mistake("byteOffset is outside this line or inside a character. Pass next unchanged.")
	}
	start += cursor.ByteOffset
	result := &pageResult{StartLine: cursor.StartLine}
	end := start
	for raw := range strings.Lines(left(w.scope[start:], 8192)) {
		result.EndLine = cursor.StartLine
		end += len(raw)
		if !strings.HasSuffix(raw, "\n") {
			cursor.ByteOffset += len(raw)
			break
		}
		cursor.StartLine++
		cursor.ByteOffset = 0
		if cursor.StartLine > cursor.EndLine {
			break
		}
	}
	if end < len(w.scope) && cursor.StartLine <= cursor.EndLine {
		result.Next = &cursor
	}
	result.Editable = w.expose(w.scope[start:end], start)
	return result, nil
}
