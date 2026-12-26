package ai

import (
	"context"
	"strings"
	"time"

	"folio/internal/offset"
	"folio/internal/tools"
)

// The assistant can look up what was said in other chats. An agent can't: it gets the
// workspace, and not what the owner said to somebody else.

const (
	chatHits  = 10
	chatBytes = 16 << 10 // of a chat at a time
)

var searchChats = tools.Define(tools.Tool{
	Name:        "search_chats",
	Description: "Find earlier chats between the owner and you, by words that all are in the name or in one message, or without a query the latest ones. With chat, read that one. Use it when the owner speaks of something from before that you don't have here.",
	Activity:    "Searching the chats…", Did: "Searched the chats for", Needs: []tools.Scope{tools.Read},
}, func(_ *tools.Call, in struct {
	Query  string `json:"query,omitempty"`
	Chat   string `json:"chat,omitempty" jsonschema:"id of a chat that was found"`
	Offset int    `json:"offset,omitempty" jsonschema:"nextOffset of the part before"`
}) (tools.Fields, error) {
	if len(in.Query) > 512 || in.Offset < 0 {
		return nil, problem("invalid_arguments", "Use a query of at most 512 bytes and no negative offset.")
	}
	return tools.Fields{"query": in.Query, "chat": in.Chat, "offset": in.Offset}, nil
})

// recalled answers search_chats.
func (s *Service) recalled(ctx context.Context, w *work, query, chat string, from int) (tools.Fields, error) {
	if chat != "" {
		return s.readChat(ctx, w, chat, from)
	}
	list, err := s.chats(ctx, oneLine(query), "")
	if err != nil {
		return nil, errHistory
	}
	hits := []tools.Fields{}
	for _, c := range list {
		if c.ID == w.ConversationID {
			continue
		}
		hit := tools.Fields{"id": c.ID, "title": c.Title, "date": c.At.In(w.now.Location()).Format(time.DateOnly)}
		if note, ok := s.docs.Lookup(c.DocumentID); ok {
			hit["note"] = note.Path
		}
		if c.Excerpt != "" {
			hit["excerpt"] = c.Excerpt
		}
		hits = append(hits, hit)
	}
	from = min(from, len(hits))
	end := min(from+chatHits, len(hits))
	out := tools.Fields{"chats": hits[from:end]}
	if end < len(hits) {
		out["nextOffset"] = end
	}
	return out, nil
}

// readChat gives the messages of a chat as text. Of a message with several versions
// it has all, because the owner can mean any.
func (s *Service) readChat(ctx context.Context, w *work, id string, from int) (tools.Fields, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT prompt,`+recordedReply+`,started FROM ai_turns WHERE conversation_id=? AND conversation_id<>'' ORDER BY seq`, id)
	if err != nil {
		return nil, errHistory
	}
	defer rows.Close()
	var text strings.Builder
	for rows.Next() {
		var prompt, reply string
		var at int64
		if rows.Scan(&prompt, &reply, &at) != nil {
			return nil, errHistory
		}
		text.WriteString("## Owner, " + time.UnixMilli(at).In(w.now.Location()).Format("2006-01-02 15:04") + "\n" + prompt + "\n\n## You\n" + reply + "\n\n")
	}
	if rows.Err() != nil {
		return nil, errHistory
	}
	all := strings.TrimSpace(text.String())
	if all == "" {
		return nil, problem("not_found", "There is no such chat. Take an id from a search.")
	}
	if from > len(all) {
		return nil, problem("invalid_offset", "The chat is shorter.")
	}
	part := offset.Left(strings.ToValidUTF8(all[from:], ""), chatBytes)
	out := tools.Fields{"messages": part}
	var title string
	if s.db.QueryRowContext(ctx, `SELECT title FROM ai_chats WHERE id=?`, id).Scan(&title) == nil {
		out["title"] = title
	}
	if next := from + len(part); next < len(all) {
		out["nextOffset"] = next
	}
	return out, nil
}
