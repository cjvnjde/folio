// Command workspace is the Folio server, together with the commands an owner
// or an agent runs beside it.
//
//   - main.go picks the command and holds the short ones
//   - config.go reads the environment
//   - serve.go puts the services together and runs the server
package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // TZ also works without the system's time zones

	"folio/internal/bridge"
	"folio/internal/server"
)

func main() {
	// Notes and credentials are for the owner's account only.
	syscall.Umask(0077)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	err := run(ctx, os.Args[1:], os.Getenv, os.Stdin, os.Stdout)
	stop()
	if err != nil {
		log.Fatal(err)
	}
}

// run is the server without arguments, and one of the commands with them.
func run(ctx context.Context, args []string, env environment, stdin io.Reader, stdout io.Writer) error {
	if len(args) == 0 {
		cfg, err := loadConfig(env)
		if err != nil {
			return err
		}
		return serve(ctx, cfg)
	}
	switch args[0] {
	case "healthcheck":
		return healthcheck(ctx, env.listen())
	case "hash-password":
		return hashPassword(stdin, stdout)
	case "reset-password":
		return resetPassword(env.data(), stdin)
	case "mcp-stdio":
		return bridge.Stdio(ctx, clientConfig(env))
	default:
		return errors.New("expected healthcheck, hash-password, reset-password or mcp-stdio")
	}
}

// healthAddress is where a server that listens on addr answers on this machine.
func healthAddress(addr string) (string, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", err
	}
	// A server on every address answers on this one. Any other has to be asked itself.
	if ip := net.ParseIP(host); host == "" || ip != nil && ip.IsUnspecified() {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/healthz", nil
}

// healthcheck asks the server on this machine whether it answers.
func healthcheck(ctx context.Context, addr string) error {
	url, err := healthAddress(addr)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return errors.New("not ready")
	}
	return nil
}

func hashPassword(stdin io.Reader, stdout io.Writer) error {
	password, err := readPassword(stdin)
	if err != nil {
		return err
	}
	hash, err := server.PasswordHash(password)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(stdout, hash)
	return err
}

func resetPassword(data string, stdin io.Reader) error {
	password, err := readPassword(stdin)
	if err != nil {
		return err
	}
	file, err := filepath.Abs(filepath.Join(data, "state", "app.sqlite"))
	if err != nil {
		return err
	}
	// mode=rw never creates a database in a folder that has none.
	address := url.URL{Scheme: "file", Path: file, RawQuery: "mode=rw&_busy_timeout=5000"}
	db, err := sql.Open("sqlite3", address.String())
	if err != nil {
		return err
	}
	defer db.Close()
	return server.ResetPassword(db, password)
}

// readPassword takes the line that echo or a password manager pipes in. It
// reads a little more than the longest password, so that a longer one is
// refused and not cut.
func readPassword(stdin io.Reader) (string, error) {
	b, err := io.ReadAll(io.LimitReader(stdin, 1027))
	if err != nil {
		return "", err
	}
	return strings.TrimSuffix(strings.TrimSuffix(string(b), "\n"), "\r"), nil
}
