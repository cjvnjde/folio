package bridge

import (
	"encoding/json"
	"log"
	"maps"

	"folio/internal/tools"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// failure is something that the agent can act on. docs/agents/tools.md lists the codes
// that an agent meets most.
func failure(code, message string) error { return &tools.Problem{Code: code, Message: message} }

// answer packs what a tool returned. Any error but a problem is a fault of this
// server, and the same call can succeed later.
func answer(tool string, fields tools.Fields, media []tools.Media, err error) (*mcp.CallToolResult, error) {
	if err == nil {
		return pack(fields, media)
	}
	problem, ok := tools.AsProblem(err)
	if !ok {
		log.Printf("mcp %s: %v", tool, err)
		problem = &tools.Problem{Code: "unavailable", Message: "Folio could not do this now. Repeat the same call later."}
	}
	out, err := pack(problem.Fields(), nil)
	if err != nil {
		return nil, err
	}
	out.IsError = true
	return out, nil
}

// pack puts the answer in the structured form for programs and in a text for
// models. The text leaves out the bytes of a file that the model sees anyway.
func pack(fields tools.Fields, media []tools.Media) (*mcp.CallToolResult, error) {
	summary := fields
	if len(media) > 0 {
		summary = maps.Clone(fields)
		delete(summary, "dataBase64")
	}
	text, err := json.Marshal(summary)
	if err != nil {
		return nil, err
	}
	out := &mcp.CallToolResult{StructuredContent: fields, Content: []mcp.Content{&mcp.TextContent{Text: string(text)}}}
	for _, m := range media {
		out.Content = append(out.Content, &mcp.ImageContent{Data: m.Data, MIMEType: m.Type})
	}
	return out, nil
}
