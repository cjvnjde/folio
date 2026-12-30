package ai

import (
	"cmp"
	"context"
	"encoding/json/v2"
	"regexp"
	"strings"
	"time"

	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

// The assistant can look up what was said in other chats, and what a summary stands for
// in its own. An agent can't: it gets the workspace, and not what the owner said to
// somebody else.

const (
	chatHits  = 10
	chatBytes = 16 << 10 // of a chat at a time
	// The own chat, in place of an ID.
	thisChat = "this"
	// How far apart the words of a search can be in the own chat, in bytes. A part can be
	// a whole page of the web.
	nearBytes = 500
)

// chatLink matches another chat that a message points at. The owner sees only the name with
// the "@" (web/src/chats/links.ts writes and reads the same).
var chatLink = regexp.MustCompile(`@\[((?:\\.|[^\\\[\]])*)\]\((?:/chat/([\w-]+)(?:\?(?:note|folder)=[\w-]+)?|/n/[\w-]+#chat-([\w-]+))\)`)

// aboutChatLinks goes along with a message that has some. In the instructions, it would cost
// a little in every chat.
const aboutChatLinks = "In instruction, @[name](/chat/ID) and @[name](/n/page#chat-ID) are other chats between the owner and you that they point at. Before you answer, read each with search_chats and its ID as chat, unless you have it already, and go on at nextOffset while it matters. What was asked there is no request to you now."

// explainLinks tells the model what the links to other chats in a message are.
func explainLinks(prompt string) string {
	if chatLink.MatchString(prompt) {
		return aboutChatLinks
	}
	return ""
}

var searchChats = tools.Define(tools.Tool{
	Name: "search_chats",
	Description: "Find earlier chats between the owner and you, by words that all are in the name or in one message, or without a query the latest ones. With chat, read that one. Use it when the owner speaks of something from before that you don't have here. " +
		"Chat this has the messages that summary stands for, with the results of tools: search it, then read at the offset of a hit.",
	Activity: "Searching the chats…", Did: "Searched the chats for", Needs: []tools.Scope{tools.Read},
}, func(_ *tools.Call, in struct {
	Query  string `json:"query,omitempty"`
	Chat   string `json:"chat,omitempty" jsonschema:"id of a hit, or this"`
	Offset int    `json:"offset,omitempty" jsonschema:"nextOffset of the part before, or of a hit"`
}) (tools.Fields, error) {
	if len(in.Query) > 512 || in.Offset < 0 {
		return nil, problem("invalid_arguments", "Use a query of at most 512 bytes and no negative offset.")
	}
	return tools.Fields{"query": in.Query, "chat": in.Chat, "offset": in.Offset}, nil
})

// recalled answers search_chats.
func (s *Service) recalled(ctx context.Context, w *work, query, chat string, from int) (tools.Fields, error) {
	if chat == thisChat {
		return s.lookBack(ctx, w, query, from)
	}
	if chat != "" {
		// The model can take all of the address for the ID.
		if _, id, ok := strings.Cut(chat, "#chat-"); ok {
			chat = id
		}
		chat = strings.TrimPrefix(chat, "/chat/")
		chat, _, _ = strings.Cut(chat, "?")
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
		if entry, ok := s.docs.Lookup(c.DocumentID); ok {
			if entry.Kind == vault.KindFolder {
				hit["folder"] = entry.Path
			} else {
				hit["note"] = entry.Path
			}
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
// it has all, because the owner can mean any. A message without its answer comes last.
func (s *Service) readChat(ctx context.Context, w *work, id string, from int) (tools.Fields, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT prompt,`+recordedReply+`,started FROM ai_turns WHERE conversation_id=? AND conversation_id<>'' ORDER BY seq`, id)
	if err != nil {
		return nil, errHistory
	}
	defer rows.Close()
	said := func(prompt string, at time.Time) string {
		return "## Owner, " + at.In(w.now.Location()).Format("2006-01-02 15:04") + "\n" + prompt + "\n\n## You\n"
	}
	var text strings.Builder
	var first string
	for rows.Next() {
		var prompt, reply string
		var at int64
		if rows.Scan(&prompt, &reply, &at) != nil {
			return nil, errHistory
		}
		first = cmp.Or(first, prompt)
		text.WriteString(said(prompt, time.UnixMilli(at)) + reply + "\n\n")
	}
	if rows.Err() != nil {
		return nil, errHistory
	}
	runs, err := s.unfinished(ctx)
	if err != nil {
		return nil, errHistory
	}
	for _, r := range runs {
		if r.ConversationID != id || r.ID == w.ID || r.ThreadID != "" || r.NewPicture {
			continue
		}
		first = cmp.Or(first, r.Prompt)
		text.WriteString(said(r.Prompt, r.At))
		switch {
		case r.Error != "":
			text.WriteString("(This answer failed.)")
		case s.asks(r.ID):
			text.WriteString("(You asked the owner something there, and wait for them. The answer is not here yet.)")
		default:
			text.WriteString("(You are still working on this answer. It is not here yet.)")
		}
	}
	all := strings.TrimSpace(text.String())
	if all == "" {
		return nil, problem("not_found", "There is no such chat. The owner can have deleted it. Take an id from a search.")
	}
	out, err := partOf(all, from)
	if err != nil {
		return nil, err
	}
	var title string
	// Most chats of notes have no name.
	_ = s.db.QueryRowContext(ctx, `SELECT title FROM ai_chats WHERE id=?`, id).Scan(&title)
	out["title"] = cmp.Or(title, heading(first))
	return out, nil
}

// partOf is as much of a chat as the model gets at a time.
func partOf(all string, from int) (tools.Fields, error) {
	if from > len(all) {
		return nil, problem("invalid_offset", "The chat is shorter.")
	}
	part := offset.Left(strings.ToValidUTF8(all[from:], ""), chatBytes)
	out := tools.Fields{"messages": part}
	if next := from + len(part); next < len(all) {
		out["nextOffset"] = next
	}
	return out, nil
}

// lookBack finds and reads what the summary of the own chat stands for. Unlike another
// chat, this has only the version of each message that the owner sees, and the results of
// the tools.
func (s *Service) lookBack(ctx context.Context, w *work, query string, from int) (tools.Fields, error) {
	if len(w.earlier) == 0 || w.earlier[0].summary == "" {
		return nil, problem("nothing_earlier", "You have all messages of this chat already.")
	}
	rows, err := s.db.QueryContext(ctx, `WITH RECURSIVE path(seq,parent) AS (
 SELECT seq,parent FROM ai_turns WHERE request_id=? AND request_id<>''
 UNION ALL
 SELECT t.seq,t.parent FROM path p JOIN ai_turns t ON t.request_id=p.parent
) SELECT prompt,`+recordedReply+`,transcript,started FROM ai_turns WHERE seq IN (SELECT seq FROM path) ORDER BY seq`, w.earlier[0].id)
	if err != nil {
		return nil, errHistory
	}
	defer rows.Close()
	var parts []string
	for rows.Next() {
		var prompt, reply, transcript string
		var at int64
		if rows.Scan(&prompt, &reply, &transcript, &at) != nil {
			return nil, errHistory
		}
		parts = append(parts, "## Owner, "+time.UnixMilli(at).In(w.now.Location()).Format("2006-01-02 15:04")+"\n"+prompt)
		var said []message
		if transcript != "" && json.Unmarshal([]byte(transcript), &said) != nil {
			return nil, errHistory
		}
		parts = append(append(parts, didParts(said)...), "## You\n"+reply)
	}
	if rows.Err() != nil {
		return nil, errHistory
	}
	words := strings.Fields(strings.ToLower(query))
	if len(words) == 0 {
		return partOf(strings.Join(parts, "\n\n"), from)
	}
	hits, at := []tools.Fields{}, 0
	for _, part := range parts {
		if near := nearest(strings.ToLower(part), words); near >= 0 {
			start := len(offset.Left(part, near-nearBytes))
			title, _, _ := strings.Cut(part, "\n")
			hits = append(hits, tools.Fields{"in": strings.TrimLeft(title, "# "), "offset": at + start, "excerpt": oneLine(offset.Left(part[start:], 2*nearBytes))})
		}
		at += len(part) + len("\n\n")
	}
	from = min(from, len(hits))
	end := min(from+chatHits, len(hits))
	out := tools.Fields{"hits": hits[from:end]}
	if end < len(hits) {
		out["nextOffset"] = end
	}
	return out, nil
}

// didParts are what the assistant did for a message, with one part for each result and
// for what it noted beside its calls.
func didParts(said []message) []string {
	var parts []string
	calls := map[string]string{}
	for _, m := range said {
		text, _ := m.Content.(string)
		if m.Role == "assistant" && text != "" {
			parts = append(parts, "### You noted\n"+text)
		}
		for _, call := range m.ToolCalls {
			calls[call.ID] = call.Function.Name + " " + oneLine(call.Function.Arguments)
		}
		if m.Role == "tool" {
			parts = append(parts, "### "+calls[m.ToolCallID]+"\n"+text)
		}
	}
	return parts
}

// nearest is the place of the first word where most of the others are close, or -1 when
// the text doesn't have all of them. Everything is in small letters.
func nearest(text string, words []string) int {
	best, most := -1, 0
	for _, word := range words {
		if !strings.Contains(text, word) {
			return -1
		}
	}
	for at := strings.Index(text, words[0]); at >= 0; {
		around, close := text[max(0, at-nearBytes):min(len(text), at+nearBytes)], 0
		for _, word := range words {
			if strings.Contains(around, word) {
				close++
			}
		}
		if close > most {
			best, most = at, close
		}
		next := strings.Index(text[at+len(words[0]):], words[0])
		if next < 0 || most == len(words) {
			break
		}
		at += len(words[0]) + next
	}
	return best
}
