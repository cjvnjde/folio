package ai

import (
	"cmp"
	"context"
	stdjson "encoding/json"
	"encoding/json/v2"
	"errors"
	"strings"
	"time"

	"folio/internal/vault"
)

// AIChatFilter narrows ListAIChats results.
type AIChatFilter struct {
	Search     string
	Kind       string // "", "own", "folder", "note"
	DocumentID string
	Limit      int // 1-100, default 20
	Offset     int
}

// AIChatSummary is one saved chat in ListAIChats.
type AIChatSummary struct {
	ID         string    `json:"id"`
	Title      string    `json:"title"`
	DocumentID string    `json:"documentId,omitempty"`
	Path       string    `json:"path,omitempty"`
	Folder     bool      `json:"folder,omitzero"`
	At         time.Time `json:"at"`
	Turns      int       `json:"turns"`
	Cost       *ChatCost `json:"cost,omitempty"`
	Excerpt    string    `json:"excerpt,omitempty"`
}

// AIChatList is the result of ListAIChats.
type AIChatList struct {
	Chats      []AIChatSummary `json:"chats"`
	NextOffset int             `json:"nextOffset,omitzero"`
}

// AIChatTurn is one saved turn returned by ReadAIChat.
type AIChatTurn struct {
	Seq          int                `json:"seq"`
	RequestID    string             `json:"requestId"`
	Parent       string             `json:"parent,omitempty"`
	PageID       string             `json:"pageId,omitempty"`
	StartedAt    time.Time          `json:"startedAt"`
	FinishedAt   time.Time          `json:"finishedAt"`
	Prompt       string             `json:"prompt"`
	Reply        string             `json:"reply"`
	Outcome      Outcome            `json:"outcome,omitempty"`
	Summary      string             `json:"summary,omitempty"`
	Topics       []string           `json:"topics,omitempty"`
	Activity     []Activity         `json:"activity,omitempty"`
	Cost         []ModelCost        `json:"cost,omitempty"`
	ContextUsed  int                `json:"contextUsed,omitzero"`
	ContextLimit int                `json:"contextLimit,omitzero"`
	Transcript   stdjson.RawMessage `json:"transcript,omitempty"`
}

// AIChatDetail is one saved chat with its turns and cost summary.
type AIChatDetail struct {
	ID         string       `json:"id"`
	Title      string       `json:"title,omitempty"`
	DocumentID string       `json:"documentId,omitempty"`
	Path       string       `json:"path,omitempty"`
	Folder     bool         `json:"folder,omitzero"`
	TotalTurns int          `json:"totalTurns"`
	Cost       ChatCost     `json:"cost"`
	Turns      []AIChatTurn `json:"turns"`
	NextOffset int          `json:"nextOffset,omitzero"`
}

// ListAIChats returns saved AI chats, newest first, for MCP debugging with the logs scope.
func (s *Service) ListAIChats(ctx context.Context, f AIChatFilter) (AIChatList, error) {
	if f.Kind != "" && f.Kind != "own" && f.Kind != "folder" && f.Kind != "note" {
		return AIChatList{}, errors.New("kind must be own, folder or note")
	}
	limit := f.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	offset := max(f.Offset, 0)

	all, err := s.chats(ctx, oneLine(f.Search), f.Kind)
	if err != nil {
		return AIChatList{}, err
	}
	if f.DocumentID != "" {
		filtered := all[:0]
		for _, c := range all {
			if c.DocumentID == f.DocumentID {
				filtered = append(filtered, c)
			}
		}
		all = filtered
	}
	total := len(all)
	if offset >= total {
		return AIChatList{Chats: []AIChatSummary{}}, nil
	}
	end := min(offset+limit, total)
	page := all[offset:end]

	out := AIChatList{Chats: make([]AIChatSummary, 0, len(page))}
	if end < total {
		out.NextOffset = end
	}
	if len(page) == 0 {
		return out, nil
	}

	// Gather turn counts and total costs for the returned page in one query.
	placeholders := strings.Repeat("?,", len(page))
	placeholders = placeholders[:len(placeholders)-1]
	args := make([]any, len(page))
	for i, c := range page {
		args[i] = c.ID
	}
	type stats struct {
		turns int
		cost  ChatCost
		any   bool
	}
	byID := make(map[string]*stats, len(page))
	rows, err := s.db.QueryContext(ctx, `SELECT conversation_id, cost FROM ai_turns WHERE conversation_id IN (`+placeholders+`) ORDER BY seq`, args...)
	if err != nil {
		return AIChatList{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, paid string
		if err := rows.Scan(&cid, &paid); err != nil {
			return AIChatList{}, err
		}
		st := byID[cid]
		if st == nil {
			st = &stats{cost: ChatCost{Exact: true}}
			byID[cid] = st
		}
		st.turns++
		var costs []ModelCost
		if paid != "" && json.Unmarshal([]byte(paid), &costs) == nil && len(costs) > 0 {
			st.cost = st.cost.plus(costs)
			st.any = true
		}
	}
	if err := rows.Err(); err != nil {
		return AIChatList{}, err
	}

	for _, c := range page {
		item := AIChatSummary{
			ID:         c.ID,
			Title:      c.Title,
			DocumentID: c.DocumentID,
			Folder:     c.Folder,
			At:         c.At,
			Excerpt:    c.Excerpt,
		}
		if c.DocumentID != "" {
			if entry, ok := s.docs.Lookup(c.DocumentID); ok {
				item.Path = entry.Path
			}
		}
		if st := byID[c.ID]; st != nil {
			item.Turns = st.turns
			if st.any {
				cp := st.cost
				item.Cost = &cp
			}
		}
		out.Chats = append(out.Chats, item)
	}
	return out, nil
}

// ReadAIChat returns one saved AI chat with its turns, costs, activity and optional model transcripts.
func (s *Service) ReadAIChat(ctx context.Context, conversationID string, offset, limit int, includeTranscript bool) (AIChatDetail, bool, error) {
	if conversationID == "" {
		return AIChatDetail{}, false, errors.New("id is required")
	}
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}

	rows, err := s.db.QueryContext(ctx, `SELECT seq, request_id, document_id, page_id, prompt, `+recordedReply+`,
		outcome, started, finished, summary, topics, activity, calls, cost, context_used, context_limit,
		parent, transcript, COALESCE((SELECT title FROM ai_chats WHERE id=ai_turns.conversation_id),'')
		FROM ai_turns WHERE conversation_id=? ORDER BY seq ASC`, conversationID)
	if err != nil {
		return AIChatDetail{}, false, err
	}
	defer rows.Close()

	detail := AIChatDetail{
		ID:    conversationID,
		Cost:  ChatCost{Exact: true},
		Turns: []AIChatTurn{},
	}
	var all []AIChatTurn
	var firstPrompt string
	for rows.Next() {
		var t AIChatTurn
		var docID, outcome, topicsRaw, activityRaw, callsRaw, costRaw, transcriptRaw, title string
		var started, finished int64
		if err := rows.Scan(
			&t.Seq, &t.RequestID, &docID, &t.PageID, &t.Prompt, &t.Reply,
			&outcome, &started, &finished, &t.Summary, &topicsRaw, &activityRaw, &callsRaw,
			&costRaw, &t.ContextUsed, &t.ContextLimit, &t.Parent, &transcriptRaw, &title,
		); err != nil {
			return AIChatDetail{}, false, err
		}
		if len(all) == 0 {
			detail.DocumentID = docID
			detail.Title = title
			firstPrompt = t.Prompt
		}
		t.Outcome = Outcome(outcome)
		t.StartedAt = time.UnixMilli(started).UTC()
		t.FinishedAt = time.UnixMilli(finished).UTC()
		if topicsRaw != "" {
			_ = json.Unmarshal([]byte(topicsRaw), &t.Topics)
		}
		if activityRaw != "" {
			_ = json.Unmarshal([]byte(activityRaw), &t.Activity)
		}
		if callsRaw != "" {
			var calls []ServerCall
			if json.Unmarshal([]byte(callsRaw), &calls) == nil {
				for _, call := range calls {
					t.Activity = append(t.Activity, Activity{Kind: ActivityKindServer, Text: "Used", Server: &call})
				}
			}
		}
		if costRaw != "" {
			if json.Unmarshal([]byte(costRaw), &t.Cost) == nil {
				detail.Cost = detail.Cost.plus(t.Cost)
			}
		}
		if includeTranscript && transcriptRaw != "" && stdjson.Valid([]byte(transcriptRaw)) {
			t.Transcript = stdjson.RawMessage(transcriptRaw)
		}
		all = append(all, t)
	}
	if err := rows.Err(); err != nil {
		return AIChatDetail{}, false, err
	}
	if len(all) == 0 {
		return AIChatDetail{}, false, nil
	}
	detail.Title = cmp.Or(detail.Title, heading(firstPrompt))
	detail.TotalTurns = len(all)
	if detail.DocumentID != "" {
		if entry, ok := s.docs.Lookup(detail.DocumentID); ok {
			detail.Path = entry.Path
			detail.Folder = entry.Kind == vault.KindFolder
		}
	}
	if offset < len(all) {
		end := min(offset+limit, len(all))
		detail.Turns = all[offset:end]
		if end < len(all) {
			detail.NextOffset = end
		}
	}
	return detail, true, nil
}
