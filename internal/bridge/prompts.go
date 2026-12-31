package bridge

import (
	"context"
	"path"
	"time"

	"folio/internal/templates"
	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// Skills in Skills/ are also prompts of MCP, which a client shows as commands (for
// example /mcp__folio__summary in Claude Code). Only the owner of the client can
// choose one, never its model.

// The SDK tells clients about tools and resources by itself. It doesn't know about
// the prompts, which come and go with the skills and differ between grants.
var capabilities = &mcp.ServerCapabilities{Prompts: &mcp.PromptCapabilities{}}

func (a access) prompts() *mcp.ListPromptsResult {
	out := &mcp.ListPromptsResult{Prompts: []*mcp.Prompt{}, Cacheable: private}
	for _, s := range templates.Skills(a.files()) {
		prompt := &mcp.Prompt{Name: s.Name, Title: path.Base(s.Name), Description: s.Description}
		for _, words := range s.Blanks {
			prompt.Arguments = append(prompt.Arguments, &mcp.PromptArgument{Name: words})
		}
		out.Prompts = append(out.Prompts, prompt)
	}
	return out
}

func (a access) prompt(name string, values map[string]string) (*mcp.GetPromptResult, error) {
	files := a.files()
	for _, s := range templates.Skills(files) {
		if s.Name != name {
			continue
		}
		text := &mcp.TextContent{Text: s.Text(files, "", "", values, time.Now())}
		return &mcp.GetPromptResult{
			Description: s.Description, Messages: []*mcp.PromptMessage{{Role: "user", Content: text}},
		}, nil
	}
	return nil, unknownPrompt()
}

func unknownPrompt() error { return invalidParams("unknown prompt") }

// registerPrompts answers prompts/list and prompts/get from the live vault, within
// the caller's grant.
func registerPrompts(server *mcp.Server, s *vault.Store) {
	server.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			switch method {
			case "prompts/list":
				a, problem, err := newAccess(ctx, s, req.GetExtra(), scopeRead)
				if problem != nil || err != nil {
					return &mcp.ListPromptsResult{Prompts: []*mcp.Prompt{}, Cacheable: private}, nil
				}
				return a.prompts(), nil
			case "prompts/get":
				params, _ := req.GetParams().(*mcp.GetPromptParams)
				a, problem, err := newAccess(ctx, s, req.GetExtra(), scopeRead)
				if params == nil || problem != nil || err != nil {
					return nil, unknownPrompt()
				}
				return a.prompt(params.Name, params.Arguments)
			}
			return next(ctx, method, req)
		}
	})
}

// forwardPrompts relays both from the workspace, which applies the grant, to a
// stdio client.
func forwardPrompts(proxy *mcp.Server, upstream *mcp.ClientSession) {
	proxy.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			switch method {
			case "prompts/list":
				params, _ := req.GetParams().(*mcp.ListPromptsParams)
				return upstream.ListPrompts(ctx, params)
			case "prompts/get":
				params, _ := req.GetParams().(*mcp.GetPromptParams)
				if params == nil {
					return nil, unknownPrompt()
				}
				return upstream.GetPrompt(ctx, params)
			}
			return next(ctx, method, req)
		}
	})
}
