package bridge

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"
)

// ClientConfig is what the stdio command needs on the agent's side.
type ClientConfig struct {
	// Socket is the private socket of the running workspace.
	Socket string
	// Token is the secret whose hash is in the workspace's grants.
	Token string
	// UploadDir has the files the agent may import. Without it there is no
	// import_asset tool.
	UploadDir string
}

// Stdio speaks MCP to a local client without opening a second store, taking a
// browser session, or exposing the static bearer credential over TCP.
func Stdio(ctx context.Context, cfg ClientConfig) error {
	upstream, err := connect(ctx, cfg)
	if err != nil {
		return err
	}
	defer upstream.Close()
	proxy := mcp.NewServer(implementation, &mcp.ServerOptions{
		Instructions: upstream.InitializeResult().Instructions, Capabilities: capabilities,
	})
	for tool, err := range upstream.Tools(ctx, nil) {
		if err != nil {
			return err
		}
		proxy.AddTool(tool, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return upstream.CallTool(ctx, &mcp.CallToolParams{Name: tool.Name, Arguments: req.Params.Arguments})
		})
	}
	if upstream.InitializeResult().Capabilities.Resources != nil {
		forwardResources(ctx, proxy, upstream)
	}
	forwardPrompts(proxy, upstream)
	if cfg.UploadDir != "" {
		root, err := os.OpenRoot(cfg.UploadDir)
		if err != nil {
			return errors.New("cannot open MCP_UPLOAD_DIR")
		}
		defer root.Close()
		registerImport(proxy, upstream, root)
	}
	return proxy.Run(ctx, &mcp.StdioTransport{})
}

func connect(ctx context.Context, cfg ClientConfig) (*mcp.ClientSession, error) {
	if cfg.Token == "" {
		return nil, errors.New("MCP_TOKEN is required")
	}
	base := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", cfg.Socket)
	}}
	transport := &mcp.StreamableClientTransport{
		Endpoint: "http://localhost/mcp", DisableStandaloneSSE: true,
		HTTPClient: &http.Client{Timeout: 130 * time.Second, CheckRedirect: noRedirect, Transport: &oauth2.Transport{
			Base: base, Source: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: cfg.Token}),
		}},
	}
	return mcp.NewClient(implementation, nil).Connect(ctx, transport, nil)
}
