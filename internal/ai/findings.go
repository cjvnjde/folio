package ai

import (
	"cmp"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"fmt"
	"slices"
	"strings"

	"folio/internal/tools"
)

// Run-scoped evidence scratchpad. During long multi-document research, room.go clears
// older tool results >1 KiB to keep the request within the model's context window.
// Pinned findings and structured helper extractions live in run memory and the run
// journal (never in the vault) and survive ordinary pruning and server restarts.

const (
	maxFindings      = 64
	maxFindingKey    = 120
	maxFindingNote   = 4 << 10
	maxFindingSource = 512
	maxFindingQuote  = 1 << 10
	maxFindingsBytes = 64 << 10
)

// finding is one compact, run-scoped evidence record.
type finding struct {
	Key    string         `json:"key"`
	Note   string         `json:"note,omitempty"`
	Source string         `json:"source,omitempty"`
	Quote  string         `json:"quote,omitempty"`
	Data   jsontext.Value `json:"data,omitempty"`
}

func (f finding) size() int {
	return len(f.Key) + len(f.Note) + len(f.Source) + len(f.Quote) + len(f.Data)
}

// scratchpad holds pinned findings for the current run only.
type scratchpad struct {
	findings []finding
}

func (s *scratchpad) bytes() (total int) {
	for _, f := range s.findings {
		total += f.size()
	}
	return total
}

func (s *scratchpad) pin(f finding) (int, error) {
	at := slices.IndexFunc(s.findings, func(old finding) bool { return old.Key == f.Key })
	nextBytes := s.bytes() + f.size()
	if at >= 0 {
		nextBytes -= s.findings[at].size()
	} else if len(s.findings) >= maxFindings {
		return len(s.findings), problem("full", fmt.Sprintf("At most %d findings can be pinned in one run. Update or remove an existing key.", maxFindings))
	}
	if nextBytes > maxFindingsBytes {
		return len(s.findings), problem("full", "Pinned findings are full. Shorten notes or remove older keys.")
	}
	if at >= 0 {
		s.findings[at] = f
	} else {
		s.findings = append(s.findings, f)
	}
	return len(s.findings), nil
}

func (s *scratchpad) unpin(key string) bool {
	at := slices.IndexFunc(s.findings, func(old finding) bool { return old.Key == key })
	if at < 0 {
		return false
	}
	s.findings = slices.Delete(s.findings, at, at+1)
	return true
}

// recordHelped automatically pins validated structured helper records into the
// run-scoped scratchpad so they remain retrievable and survive pruning. It returns
// the titles of those that there is no room for.
func (s *scratchpad) recordHelped(list []helped) (left []string) {
	for _, h := range list {
		if len(h.Data) == 0 {
			continue
		}
		base := shorten(oneLine(cmp.Or(h.Task.Title, h.Task.Text)), maxFindingKey)
		if base == "" {
			continue
		}
		key := s.uniqueKey(base)
		if _, err := s.pin(finding{Key: key, Data: slices.Clone(h.Data)}); err != nil {
			left = append(left, base)
		}
	}
	return left
}

func (s *scratchpad) uniqueKey(base string) string {
	taken := func(k string) bool {
		return slices.ContainsFunc(s.findings, func(f finding) bool { return f.Key == k })
	}
	if !taken(base) {
		return base
	}
	for n := 2; ; n++ {
		suffix := fmt.Sprintf(" (%d)", n)
		cand := shorten(base, maxFindingKey-len(suffix)) + suffix
		if !taken(cand) {
			return cand
		}
	}
}

func hasStructuredHelped(list []helped) bool {
	return slices.ContainsFunc(list, func(h helped) bool { return len(h.Data) > 0 })
}

type findingArgs struct {
	Key    string `json:"key,omitempty"`
	Note   string `json:"note,omitempty"`
	Source string `json:"source,omitempty"`
	Quote  string `json:"quote,omitempty"`
}

var pinFinding = tools.DefineWith(tools.Tool{
	Name: "pin_finding",
	Description: "Keep a compact finding in working memory for this run so it survives when older tool results are cleared. Never changes any note. " +
		"Pass key and note (with optional source and quote) to save or update, key alone to remove, or no arguments to list all pinned findings.",
	Activity: "Noting findings…", Needs: []tools.Scope{tools.Read},
}, tools.SchemaOf(`{"type":"object","additionalProperties":false,"properties":{
  "key":{"type":"string","description":"Short label such as paper or topic"},
  "note":{"type":"string","description":"Compact facts, numbers and limits"},
  "source":{"type":"string","description":"Note path or URL"},
  "quote":{"type":"string","description":"Exact words from the source"}
}}`), func(_ *tools.Call, in findingArgs) (tools.Fields, error) {
	key := oneLine(in.Key)
	note := strings.TrimSpace(in.Note)
	source := strings.TrimSpace(in.Source)
	quote := strings.TrimSpace(in.Quote)
	switch {
	case key == "" && (note != "" || source != "" || quote != ""):
		return nil, problem("invalid_arguments", "Give a short key for this finding.")
	case len(key) > maxFindingKey:
		return nil, problem("invalid_arguments", fmt.Sprintf("A key can have at most %d bytes.", maxFindingKey))
	case len(note) > maxFindingNote:
		return nil, problem("invalid_arguments", fmt.Sprintf("A finding note can have at most %d bytes.", maxFindingNote))
	case len(source) > maxFindingSource:
		return nil, problem("invalid_arguments", fmt.Sprintf("A source can have at most %d bytes.", maxFindingSource))
	case len(quote) > maxFindingQuote:
		return nil, problem("invalid_arguments", fmt.Sprintf("A quote can have at most %d bytes.", maxFindingQuote))
	case key != "" && note == "" && (source != "" || quote != ""):
		return nil, problem("invalid_arguments", "Include note with source or quote, or pass key alone to remove it.")
	}
	return tools.Fields{"finding": findingArgs{Key: key, Note: note, Source: source, Quote: quote}}, nil
})

func (w *work) applyFinding(in findingArgs) (tools.Fields, error) {
	if in.Key == "" {
		list := w.findings
		if list == nil {
			list = []finding{}
		}
		return tools.Fields{"findings": list}, nil
	}
	if in.Note == "" {
		if !w.unpin(in.Key) {
			return nil, problem("not_found", "No pinned finding with key "+in.Key+".")
		}
		return tools.Fields{"removed": in.Key, "count": len(w.findings)}, nil
	}
	count, err := w.pin(finding{Key: in.Key, Note: in.Note, Source: in.Source, Quote: in.Quote})
	if err != nil {
		return nil, err
	}
	return tools.Fields{"pinned": in.Key, "count": count}, nil
}

func (w *work) replayFinding(rawArgs string) {
	var in findingArgs
	if json.Unmarshal([]byte(rawArgs), &in) != nil {
		return
	}
	in.Key = oneLine(in.Key)
	in.Note = strings.TrimSpace(in.Note)
	in.Source = strings.TrimSpace(in.Source)
	in.Quote = strings.TrimSpace(in.Quote)
	_, _ = w.applyFinding(in)
}
