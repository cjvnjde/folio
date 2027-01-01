package bridge

import (
	"context"

	"folio/internal/ai"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// AILogs reads full AI provider call logs and saved AI chats for debugging.
type AILogs interface {
	ListCallLogs(ctx context.Context, filter ai.CallLogFilter) (ai.CallLogList, error)
	ReadCallLog(ctx context.Context, id int64, part string, offset, limit int) (ai.CallLogDetail, bool, error)
	ListAIChats(ctx context.Context, filter ai.AIChatFilter) (ai.AIChatList, error)
	ReadAIChat(ctx context.Context, conversationID string, offset, limit int, includeTranscript bool) (ai.AIChatDetail, bool, error)
}

type listAILogsArgs struct {
	Limit          int    `json:"limit,omitempty" jsonschema:"Maximum number of entries to return (1-100, default 20)"`
	BeforeID       int64  `json:"beforeId,omitempty" jsonschema:"Return entries with id lower than this for pagination"`
	RequestID      string `json:"requestId,omitempty" jsonschema:"Filter by AI run requestId"`
	ConversationID string `json:"conversationId,omitempty" jsonschema:"Filter by chat conversationId"`
	Kind           string `json:"kind,omitempty" jsonschema:"Filter by call kind (e.g. chat, comment, task, image, voice, embed, batch, models)"`
	Provider       string `json:"provider,omitempty" jsonschema:"Filter by provider name"`
	Model          string `json:"model,omitempty" jsonschema:"Filter by model name substring"`
	Status         int    `json:"status,omitempty" jsonschema:"Filter by HTTP status code"`
	ErrorsOnly     bool   `json:"errorsOnly,omitempty" jsonschema:"Only return failed calls (HTTP >= 400 or transport error)"`
	Search         string `json:"search,omitempty" jsonschema:"Substring match across request body, response body, URL or error"`
}

type readAILogArgs struct {
	ID     int64  `json:"id" jsonschema:"ID of the logged AI call from list_ai_logs"`
	Part   string `json:"part,omitempty" jsonschema:"Which part to return: all (default), request, or response"`
	Offset int    `json:"offset,omitempty" jsonschema:"Byte offset into the body when reading request or response in parts"`
	Limit  int    `json:"limit,omitempty" jsonschema:"Maximum bytes to return per body (default 65536, max 524288)"`
}

type listAIChatsArgs struct {
	Search     string `json:"search,omitempty" jsonschema:"Filter chats by words in title, note path, or messages"`
	Kind       string `json:"kind,omitempty" jsonschema:"Filter by chat kind: own, folder, or note"`
	DocumentID string `json:"documentId,omitempty" jsonschema:"Filter by note or folder ID, exact vault path, or copied Folio link"`
	Limit      int    `json:"limit,omitempty" jsonschema:"Maximum number of chats to return (1-100, default 20)"`
	Offset     int    `json:"offset,omitempty" jsonschema:"nextOffset from the previous page"`
}

type readAIChatArgs struct {
	ID                string `json:"id" jsonschema:"Chat conversationId from list_ai_chats"`
	Offset            int    `json:"offset,omitempty" jsonschema:"Turn offset for pagination (nextOffset from the previous page)"`
	Limit             int    `json:"limit,omitempty" jsonschema:"Maximum number of turns to return (1-100, default 20)"`
	IncludeTranscript bool   `json:"includeTranscript,omitempty" jsonschema:"Include each turn's saved model transcript (tool calls, arguments and results)"`
}

func registerLogs(server *mcp.Server, s *vault.Store, logs AILogs) {
	register(server, s, own{
		name:        "list_ai_logs",
		scopes:      []string{scopeLogs},
		readOnly:    true,
		description: "List recent full AI provider HTTP calls captured when Log AI calls is enabled in Settings → AI. Returns metadata without full bodies; use read_ai_log to inspect a specific call.",
	}, func(a access, in listAILogsArgs) (tools.Fields, error) {
		if logs == nil {
			return nil, failure("unavailable", "AI call logs are not available.")
		}
		res, err := logs.ListCallLogs(a.ctx, ai.CallLogFilter{
			Limit:          in.Limit,
			BeforeID:       in.BeforeID,
			RequestID:      in.RequestID,
			ConversationID: in.ConversationID,
			Kind:           in.Kind,
			Provider:       in.Provider,
			Model:          in.Model,
			Status:         in.Status,
			ErrorsOnly:     in.ErrorsOnly,
			Search:         in.Search,
		})
		if err != nil {
			return nil, err
		}
		fields := tools.Fields{"enabled": res.Enabled, "logs": res.Logs}
		if res.NextBeforeID > 0 {
			fields["nextBeforeId"] = res.NextBeforeID
		}
		return fields, nil
	})

	register(server, s, own{
		name:        "read_ai_log",
		scopes:      []string{scopeLogs},
		readOnly:    true,
		description: "Read one logged AI provider HTTP call by id, including redacted headers and full request/response bodies (with optional part and byte offset/limit slicing).",
	}, func(a access, in readAILogArgs) (tools.Fields, error) {
		if logs == nil {
			return nil, failure("unavailable", "AI call logs are not available.")
		}
		if in.ID <= 0 {
			return nil, failure("invalid_argument", "id must be a positive integer from list_ai_logs.")
		}
		detail, ok, err := logs.ReadCallLog(a.ctx, in.ID, in.Part, in.Offset, in.Limit)
		if err != nil {
			return nil, failure("invalid_argument", err.Error())
		}
		if !ok {
			return nil, failure("not_found", "That AI log entry was not found.")
		}
		return tools.Fields{"log": detail}, nil
	})

	register(server, s, own{
		name:        "list_ai_chats",
		scopes:      []string{scopeLogs},
		readOnly:    true,
		description: "List saved AI chats with their note path, turn count and cost summary. Use read_ai_chat to inspect turns, tool activity, token usage and transcripts.",
	}, func(a access, in listAIChatsArgs) (tools.Fields, error) {
		if logs == nil {
			return nil, failure("unavailable", "AI chats are not available.")
		}
		docID := in.DocumentID
		if docID != "" {
			if entry, ok := a.files().Lookup(docID); ok {
				docID = entry.ID
			} else if entry, ok := tools.At(a.files(), docID); ok {
				docID = entry.ID
			}
		}
		res, err := logs.ListAIChats(a.ctx, ai.AIChatFilter{
			Search:     in.Search,
			Kind:       in.Kind,
			DocumentID: docID,
			Limit:      in.Limit,
			Offset:     in.Offset,
		})
		if err != nil {
			return nil, failure("invalid_argument", err.Error())
		}
		fields := tools.Fields{"chats": res.Chats}
		if res.NextOffset > 0 {
			fields["nextOffset"] = res.NextOffset
		}
		return fields, nil
	})

	register(server, s, own{
		name:        "read_ai_chat",
		scopes:      []string{scopeLogs},
		readOnly:    true,
		description: "Read one saved AI chat by conversationId, including prompts, replies, tool activity, token usage, cost, context size and optional saved model transcripts.",
	}, func(a access, in readAIChatArgs) (tools.Fields, error) {
		if logs == nil {
			return nil, failure("unavailable", "AI chats are not available.")
		}
		if in.ID == "" {
			return nil, failure("invalid_argument", "id must be a conversationId from list_ai_chats.")
		}
		detail, ok, err := logs.ReadAIChat(a.ctx, in.ID, in.Offset, in.Limit, in.IncludeTranscript)
		if err != nil {
			return nil, failure("invalid_argument", err.Error())
		}
		if !ok {
			return nil, failure("not_found", "That AI chat was not found.")
		}
		return tools.Fields{"chat": detail}, nil
	})
}
