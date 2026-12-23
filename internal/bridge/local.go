package bridge

import (
	"context"
	"errors"
	"net"
	"net/http"
	"os"
	"syscall"
	"time"
)

// serveLocal listens on the private socket until ctx ends.
func serveLocal(ctx context.Context, path string, h http.Handler) error {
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
