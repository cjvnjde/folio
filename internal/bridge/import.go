package bridge

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"os"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type importArgs struct {
	change
	Path   string `json:"path" jsonschema:"Path from the root of the vault, with the name of the file"`
	Source string `json:"source" jsonschema:"Relative path inside the client's configured MCP_UPLOAD_DIR"`
}

// This tool lives only on the stdio client. A remote caller can never ask
// the workspace service to read an arbitrary server path.
func registerImport(proxy *mcp.Server, upstream *mcp.ClientSession, root *os.Root) {
	mcp.AddTool(proxy, &mcp.Tool{Name: "import_asset", Description: "Upload a file from MCP_UPLOAD_DIR without its content passing through you. A .md file becomes a note. Choose the folder as for upload_asset. Use expectedRevision 0, then attach_file with the returned ID."},
		func(ctx context.Context, _ *mcp.CallToolRequest, in importArgs) (*mcp.CallToolResult, any, error) {
			reject := errors.New("Choose a regular file within MCP_UPLOAD_DIR and a new vault path")
			if !vault.ValidPath(in.Source) || !vault.ValidPath(in.Path) || in.Expected != 0 {
				return nil, nil, reject
			}
			info, err := root.Stat(in.Source)
			if err != nil || !info.Mode().IsRegular() || info.Size() > 512<<20 {
				return nil, nil, reject
			}
			f, err := root.Open(in.Source)
			if err != nil {
				return nil, nil, reject
			}
			defer f.Close()
			current, err := f.Stat()
			if err != nil || !os.SameFile(info, current) {
				return nil, nil, reject
			}
			h := sha256.New()
			if n, err := io.Copy(h, io.LimitReader(f, info.Size()+1)); err != nil || n != info.Size() {
				return nil, nil, reject
			}
			args := uploadArgs{uploadMeta: uploadMeta{change: in.change, Path: in.Path, Total: info.Size(), SHA: hex.EncodeToString(h.Sum(nil))}}
			buf := make([]byte, min(partLimit, info.Size()))
			for {
				n := min(int64(len(buf)), info.Size()-args.Offset)
				if _, err = f.ReadAt(buf[:n], args.Offset); err != nil {
					return nil, nil, reject
				}
				args.Data = base64.StdEncoding.EncodeToString(buf[:n])
				reply, err := upstream.CallTool(ctx, &mcp.CallToolParams{Name: "upload_asset", Arguments: args})
				if err != nil || reply.IsError || args.Offset+n == info.Size() {
					return reply, nil, err
				}
				if out, ok := reply.StructuredContent.(map[string]any); ok && out["id"] != nil {
					// The original upload already committed.
					return reply, nil, nil
				}
				args.Offset += n
			}
		})
}
