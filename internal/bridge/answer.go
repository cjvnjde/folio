package bridge

import (
	"encoding/json"
	"maps"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// answer is what a tool returns. It turns itself into the form the SDK sends.
type answer interface {
	send() (*mcp.CallToolResult, any, error)
}

// result is a structured answer. One with a "code" is a failure: docs/mcp.md
// lists the codes an agent can act on.
type result map[string]any

func failure(code string) result { return result{"code": code} }

func (r result) failed() bool { return r["code"] != nil }

func (r result) send() (*mcp.CallToolResult, any, error) {
	if !r.failed() {
		return nil, r, nil
	}
	// The SDK only packs the structured answer when there is no error.
	text, err := json.Marshal(r)
	return &mcp.CallToolResult{
		IsError: true, StructuredContent: r,
		Content: []mcp.Content{&mcp.TextContent{Text: string(text)}},
	}, nil, err
}

// pictured is a result whose file a model can look at. The structured answer
// keeps the bytes for programs, so the text leaves them out instead of sending
// them twice.
type pictured struct {
	result
	image image
}

func (p pictured) send() (*mcp.CallToolResult, any, error) {
	summary := maps.Clone(p.result)
	delete(summary, "dataBase64")
	text, err := json.Marshal(summary)
	return &mcp.CallToolResult{Content: []mcp.Content{
		&mcp.TextContent{Text: string(text)},
		&mcp.ImageContent{Data: p.image.data, MIMEType: p.image.mime},
	}}, p.result, err
}

const pageSize = 100

// page is a part of a list under its key, with the offset of the next part.
func page[T any](key string, items []T, offset int) result {
	if offset < 0 {
		return failure("invalid_offset")
	}
	items = items[min(offset, len(items)):]
	out := result{}
	if len(items) > pageSize {
		items = items[:pageSize]
		out["nextOffset"] = offset + pageSize
	}
	if items == nil {
		items = []T{}
	}
	out[key] = items
	return out
}
