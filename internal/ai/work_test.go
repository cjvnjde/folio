package ai

import (
	"strings"
	"testing"
)

func TestPrepareRefusesInvalidRequests(t *testing.T) {
	s, _, _ := fixture(t, nil)
	other := "other text"
	for name, tc := range map[string]struct {
		change func(*RunRequest)
		want   error
	}{
		"document ID":          {func(q *RunRequest) { q.DocumentID = "../main" }, errRequest},
		"unknown note":         {func(q *RunRequest) { q.DocumentID = "missing" }, errRequest},
		"blank prompt":         {func(q *RunRequest) { q.Prompt = " \n" }, errRequest},
		"theme":                {func(q *RunRequest) { q.Theme = "sepia" }, errRequest},
		"time":                 {func(q *RunRequest) { q.Now = "today" }, errRequest},
		"conversation ID":      {func(q *RunRequest) { q.ConversationID = "a b" }, errRequest},
		"too many files":       {func(q *RunRequest) { q.AutoIDs = strings.Split("a,b,c,d,e,f,g", ",") }, errRequest},
		"too many passages":    {func(q *RunRequest) { q.Passages = make([]Passage, maxPassages+1) }, errRequest},
		"thread, no passage":   {func(q *RunRequest) { q.ThreadID = "thread" }, errRequest},
		"text of another hash": {func(q *RunRequest) { q.Text = &other }, errSnapshot},
		"future revision":      {func(q *RunRequest) { q.BaseRevision = 2 }, errSnapshot},
		"missing revision":     {func(q *RunRequest) { q.BaseRevision = 0 }, errSnapshot},
		"file twice":           {func(q *RunRequest) { q.LinkIDs, q.ContextIDs = []string{"extra"}, []string{"extra"} }, errContext},
		"the note as a file":   {func(q *RunRequest) { q.ContextIDs = []string{"main"} }, errContext},
	} {
		q := snapshot("invalid", "one two")
		tc.change(&q)
		if _, err := s.prepare(q); err != tc.want {
			t.Errorf("%s: got %v, want %v", name, err, tc.want)
		}
	}
	if w, err := s.prepare(snapshot("valid", "one two")); err != nil || w.ConversationID != "valid" || w.Model != "synthetic-model" {
		t.Errorf("a plain request: %v", err)
	}
}
