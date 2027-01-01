package bridge

import (
	"context"

	"folio/internal/ai"
	"folio/internal/tools"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// AILogs reads full AI provider call logs captured when the owner enables logging.
type AILogs interface {
	ListCallLogs(ctx context.Context, filter ai.CallLogFilter) (ai.CallLogList, error)
	ReadCallLog(ctx context.Context, id int64, part string, offset, limit int) (ai.CallLogDetail, bool, error)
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
}
