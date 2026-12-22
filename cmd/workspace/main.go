package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // TZ also works without the system's time zones

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/bridge"
	"folio/internal/server"
	"folio/internal/vault"
	"folio/web"
)

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}
func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
func run() error {
	syscall.Umask(0077)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	addr := env("LISTEN_ADDR", "127.0.0.1:8080")
	data := env("DATA_DIR", "data")
	if err := os.Setenv("DATA_DIR", data); err != nil {
		return err
	}
	if err := mime.AddExtensionType(".mjs", "text/javascript"); err != nil {
		return err
	}
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "healthcheck":
			_, port, err := net.SplitHostPort(addr)
			if err != nil {
				return err
			}
			client := http.Client{Timeout: 3 * time.Second}
			res, err := client.Get("http://127.0.0.1:" + port + "/healthz")
			if err != nil {
				return err
			}
			res.Body.Close()
			if res.StatusCode != 200 {
				return errors.New("not ready")
			}
			return nil
		case "hash-password", "reset-password":
			b, err := io.ReadAll(io.LimitReader(os.Stdin, 1027))
			if err != nil {
				return err
			}
			password := strings.TrimSuffix(strings.TrimSuffix(string(b), "\n"), "\r")
			if os.Args[1] == "hash-password" {
				h, err := server.PasswordHash(password)
				if err != nil {
					return err
				}
				fmt.Println(h)
				return nil
			}
			db, err := sql.Open("sqlite3", "file:"+filepath.Join(data, "state", "app.sqlite")+"?mode=rw&_busy_timeout=5000")
			if err != nil {
				return err
			}
			defer db.Close()
			return server.ResetPassword(db, password)
		case "mcp-stdio":
			return bridge.Stdio(ctx)
		default:
			return errors.New("expected healthcheck, hash-password, reset-password or mcp-stdio")
		}
	}
	origin := strings.TrimSuffix(env("APP_ORIGIN", "http://127.0.0.1:8080"), "/")
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || !(u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())) {
		return errors.New("APP_ORIGIN must be an HTTPS origin or loopback HTTP origin")
	}
	limit, err := strconv.ParseInt(env("UPLOAD_LIMIT_MIB", "64"), 10, 64)
	if err != nil || limit < 1 || limit > 512 {
		return errors.New("UPLOAD_LIMIT_MIB must be 1–512")
	}
	theme := env("THEME", "system")
	if theme != "system" && theme != "dark" && theme != "light" {
		return errors.New("THEME must be system, dark or light")
	}
	vim, err := strconv.ParseBool(env("VIM_MODE", "false"))
	if err != nil {
		return errors.New("VIM_MODE must be true or false")
	}
	assets := strings.TrimSuffix(os.Getenv("ATTACHMENT_FOLDER"), "/")
	if assets != "" && !vault.ValidPath(assets) {
		return errors.New("ATTACHMENT_FOLDER must be a vault-relative folder")
	}
	store, err := vault.Open(data)
	if err != nil {
		return err
	}
	defer store.Close()
	provider, err := ai.New(data, store)
	if err != nil {
		return err
	}
	defer provider.Close()
	worker, err := backup.New(data, store)
	if err != nil {
		return err
	}
	defer worker.Close()
	cfg := server.Config{
		Origin: origin, VaultName: env("VAULT_NAME", "Folio"), UploadLimit: limit << 20,
		Theme: theme, VimMode: vim, Assets: assets,
	}
	handler, err := server.New(ctx, cfg, store, provider, worker, web.Files())
	if err != nil {
		return err
	}
	srv := http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 2 * time.Minute, IdleTimeout: 90 * time.Second, MaxHeaderBytes: 16384, BaseContext: func(net.Listener) context.Context { return ctx }}
	go worker.Run(ctx)
	done := make(chan error, 1)
	go func() { done <- srv.ListenAndServe() }()
	select {
	case err := <-done:
		stop()
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	return srv.Shutdown(shutdown)
}
