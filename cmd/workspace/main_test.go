package main

import (
	"bytes"
	"context"
	"net"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const password = "a temporary test phrase"

func command(t *testing.T, env environment, stdin string, args ...string) (string, error) {
	t.Helper()
	var stdout bytes.Buffer
	err := run(t.Context(), args, env, strings.NewReader(stdin), &stdout)
	return stdout.String(), err
}

func TestServerStartsAnswersAndStops(t *testing.T) {
	hash, err := command(t, variables(nil), password+"\n", "hash-password")
	if err != nil {
		t.Fatal(err)
	}
	env := variables(map[string]string{
		// Its signs mean something in an address, and that of a database is one.
		"DATA_DIR": filepath.Join(t.TempDir(), "Notes #1?"), "LISTEN_ADDR": freeAddress(t), "OWNER_PASSWORD_HASH": strings.TrimSpace(hash),
	})
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	stopped := make(chan error, 1)
	go func() { stopped <- run(ctx, nil, env, strings.NewReader(""), &bytes.Buffer{}) }()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		_, err := command(t, env, "", "healthcheck")
		if err == nil {
			break
		}
		select {
		case err := <-stopped:
			t.Fatal("the server ended by itself: ", err)
		default:
		}
		if time.Now().After(deadline) {
			t.Fatal("never became healthy: ", err)
		}
	}
	// The owner can change a forgotten password without stopping the server.
	if _, err := command(t, env, "another temporary phrase\r\n", "reset-password"); err != nil {
		t.Error(err)
	}
	stop()
	select {
	case err := <-stopped:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the server did not stop")
	}
	if _, err := command(t, env, "", "healthcheck"); err == nil {
		t.Error("a stopped server passed the healthcheck")
	}
}

func TestServerRefusesToStart(t *testing.T) {
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer taken.Close()
	hash, err := command(t, variables(nil), password, "hash-password")
	if err != nil {
		t.Fatal(err)
	}
	for name, set := range map[string]map[string]string{
		"without an owner":      {},
		"on a port in use":      {"OWNER_PASSWORD_HASH": strings.TrimSpace(hash), "LISTEN_ADDR": taken.Addr().String()},
		"with an invalid theme": {"THEME": "sepia"},
	} {
		t.Run(name, func(t *testing.T) {
			set["DATA_DIR"] = t.TempDir()
			if _, err := command(t, variables(set), ""); err == nil {
				t.Fatal("no error")
			}
		})
	}
}

func TestPasswordCommands(t *testing.T) {
	empty := variables(map[string]string{"DATA_DIR": t.TempDir()})
	for _, refused := range []string{"", "too short", strings.Repeat("x", 1025), strings.Repeat("x", 5000)} {
		if out, err := command(t, empty, refused, "hash-password"); err == nil || out != "" {
			t.Errorf("hashed a password of %d bytes: %s", len(refused), out)
		}
	}
	if _, err := command(t, empty, strings.Repeat("x", 1024)+"\r\n", "hash-password"); err != nil {
		t.Error("refused the longest password: ", err)
	}
	if _, err := command(t, empty, password, "reset-password"); err == nil {
		t.Error("reset the password of a data folder without a vault")
	}
}

func TestUnknownCommand(t *testing.T) {
	if _, err := command(t, variables(nil), "", "serve"); err == nil || !strings.Contains(err.Error(), "expected healthcheck") {
		t.Fatal(err)
	}
}

// freeAddress is a port that nothing used a moment ago.
func freeAddress(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().String()
}

func TestHealthcheckAsksWhereTheServerListens(t *testing.T) {
	for addr, want := range map[string]string{
		"127.0.0.1:8080":   "http://127.0.0.1:8080/healthz",
		"0.0.0.0:8080":     "http://127.0.0.1:8080/healthz",
		":8080":            "http://127.0.0.1:8080/healthz",
		"[::]:8080":        "http://127.0.0.1:8080/healthz",
		"[::1]:8080":       "http://[::1]:8080/healthz",
		"192.168.1.5:9000": "http://192.168.1.5:9000/healthz",
		"notes.local:8080": "http://notes.local:8080/healthz",
	} {
		if got, err := healthAddress(addr); err != nil || got != want {
			t.Errorf("%s: asks %s, %v; want %s", addr, got, err, want)
		}
	}
	if _, err := healthAddress("8080"); err == nil {
		t.Error("an address without a port passed")
	}
}
