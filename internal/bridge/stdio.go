package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"sync"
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
	tools := forwardedTools{proxy: proxy, upstream: upstream}
	if err := tools.refresh(ctx); err != nil {
		return err
	}
	tools.forward()
	go tools.follow(ctx, time.Minute)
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

// forwardedTools are those of the workspace in the proxy. Which ones there are can change in the
// settings while an agent is connected.
type forwardedTools struct {
	proxy    *mcp.Server
	upstream *mcp.ClientSession

	mu    sync.Mutex
	known map[string][]byte // each tool as the proxy has it
}

// refresh takes over what changed in the workspace. The proxy then tells its client. If the
// workspace can't be reached, the tools stay as they are.
func (f *forwardedTools) refresh(ctx context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := map[string][]byte{}
	var changed []*mcp.Tool
	for tool, err := range f.upstream.Tools(ctx, nil) {
		if err != nil {
			return err
		}
		if now[tool.Name], err = json.Marshal(tool); err != nil {
			return err
		}
		if !bytes.Equal(now[tool.Name], f.known[tool.Name]) {
			changed = append(changed, tool)
		}
	}
	for _, tool := range changed {
		f.proxy.AddTool(tool, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return f.upstream.CallTool(ctx, &mcp.CallToolParams{Name: tool.Name, Arguments: req.Params.Arguments})
		})
	}
	for name := range f.known {
		if now[name] == nil {
			f.proxy.RemoveTools(name)
		}
	}
	f.known = now
	return nil
}

// forward makes each list of tools anew, as the workspace does.
func (f *forwardedTools) forward() {
	f.proxy.AddReceivingMiddleware(func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			if method == "tools/list" {
				_ = f.refresh(ctx)
			}
			return next(ctx, method, req)
		}
	})
}

// follow looks for changes until ctx ends, for clients that ask for the list only once and wait to
// hear of a change.
func (f *forwardedTools) follow(ctx context.Context, every time.Duration) {
	ticks := time.NewTicker(every)
	defer ticks.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticks.C:
			_ = f.refresh(ctx)
		}
	}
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
