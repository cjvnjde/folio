package bridge

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"
	"golang.org/x/oauth2"
)

func socketPath() string {
	if path := os.Getenv("MCP_SOCKET"); path != "" {
		return path
	}
	data := os.Getenv("DATA_DIR")
	if data == "" {
		data = "/data"
	}
	return filepath.Join(data, "state", "mcp.sock")
}

func serveLocal(ctx context.Context, h http.Handler) error {
	path := socketPath()
	// A crash can leave an unbound socket. Never replace a file or unlink a
	// socket with a live listener, including another running workspace.
	if st, err := os.Lstat(path); err == nil && st.Mode()&os.ModeSocket != 0 {
		c, err := net.DialTimeout("unix", path, time.Second)
		if err == nil {
			c.Close()
			return errors.New("MCP socket already in use")
		}
		if errors.Is(err, syscall.ECONNREFUSED) {
			if err := os.Remove(path); err != nil {
				return err
			}
		}
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	if err := os.Chmod(path, 0600); err != nil {
		ln.Close()
		return err
	}
	server := &http.Server{Handler: h, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, IdleTimeout: time.Minute}
	go func() {
		stop := context.AfterFunc(ctx, func() { server.Close() })
		defer stop()
		server.Serve(ln)
	}()
	return nil
}

var implementation = &mcp.Implementation{Name: "folio", Version: "1.0.0"}

func connectLocal(ctx context.Context) (*mcp.ClientSession, error) {
	token := os.Getenv("MCP_TOKEN")
	if token == "" {
		return nil, errors.New("MCP_TOKEN is required")
	}
	path := socketPath()
	base := &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	}}
	transport := &mcp.StreamableClientTransport{
		Endpoint: "http://localhost/mcp", DisableStandaloneSSE: true,
		HTTPClient: &http.Client{Timeout: 130 * time.Second, CheckRedirect: noRedirect, Transport: &oauth2.Transport{
			Base: base, Source: oauth2.StaticTokenSource(&oauth2.Token{AccessToken: token}),
		}},
	}
	return mcp.NewClient(implementation, nil).Connect(ctx, transport, nil)
}

// Stdio speaks MCP to a local client without opening a second store, taking a
// browser session, or exposing the static bearer credential over TCP.
func Stdio(ctx context.Context) error {
	upstream, err := connectLocal(ctx)
	if err != nil {
		return err
	}
	defer upstream.Close()
	proxy := mcp.NewServer(implementation, nil)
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
	if dir := os.Getenv("MCP_UPLOAD_DIR"); dir != "" {
		root, err := os.OpenRoot(dir)
		if err != nil {
			return errors.New("cannot open MCP_UPLOAD_DIR")
		}
		defer root.Close()
		registerImport(proxy, upstream, root)
	}
	return proxy.Run(ctx, &mcp.StdioTransport{})
}
