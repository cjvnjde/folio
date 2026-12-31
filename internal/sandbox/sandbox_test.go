package sandbox

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func samplePNG(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestParseURL(t *testing.T) {
	valid := map[string]string{
		"":                               "",
		"  ":                             "",
		"unix:///run/sandbox/s.sock":     "unix:///run/sandbox/s.sock",
		"http://127.0.0.1:8090":          "http://127.0.0.1:8090",
		"http://sandbox:8090/":           "http://sandbox:8090",
		"https://sandbox.internal:8443":  "https://sandbox.internal:8443",
		"unix:///tmp//folio/./sand.sock": "unix:///tmp/folio/sand.sock",
	}
	for raw, want := range valid {
		cfg, err := ParseURL(raw)
		if err != nil || cfg.URL != want {
			t.Errorf("ParseURL(%q) = (%q, %v), want (%q, nil)", raw, cfg.URL, err, want)
		}
	}
	invalid := []string{
		"ftp://127.0.0.1:8090",
		"unix://relative/path.sock",
		"unix:///",
		"http://127.0.0.1:8090/execute",
		"http://user:pass@127.0.0.1:8090",
		"http://127.0.0.1:8090?a=1",
		"not a url",
	}
	for _, raw := range invalid {
		if cfg, err := ParseURL(raw); err == nil {
			t.Errorf("ParseURL(%q) succeeded with %+v, want error", raw, cfg)
		}
	}
}

func TestExecuteAndOutputValidation(t *testing.T) {
	pic := samplePNG(t, 12, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/healthz":
			w.Write([]byte(`{"ok":true,"python":"3.12.0","packages":["numpy"]}`))
		case "/execute":
			var req wireRequest
			if err := json.UnmarshalRead(r.Body, &req); err != nil {
				t.Error(err)
			}
			if req.Code != "print(1)" || len(req.Files) != 1 || req.Files[0].Path != "Lab/data.csv" {
				t.Errorf("unexpected req: %+v", req)
			}
			resp := wireResponse{
				OK:         true,
				ExitCode:   0,
				DurationMS: 42,
				Stdout:     "1\n",
				Result:     jsontext.Value(`{"factorial":15511210043330985984000000,"id":9007199254740993}`),
				Outputs: []wireOutput{
					{Name: "plot.png", MIMEType: "image/png", Data: base64.StdEncoding.EncodeToString(pic)},
					{Name: "summary.csv", MIMEType: "text/csv", Data: base64.StdEncoding.EncodeToString([]byte("a,b\n1,2\n"))},
					{Name: "../escape.txt", MIMEType: "text/plain", Data: base64.StdEncoding.EncodeToString([]byte("nope"))},
					{Name: "forged.png", MIMEType: "image/png", Data: base64.StdEncoding.EncodeToString([]byte("not png"))},
					{Name: "bin.txt", MIMEType: "text/plain", Data: base64.StdEncoding.EncodeToString([]byte{0x00, 0x01})},
				},
			}
			data, _ := json.Marshal(resp)
			w.Write(data)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	client, err := New(Config{URL: srv.URL, Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	health, err := client.Health(t.Context())
	if err != nil || !health.OK || health.Python != "3.12.0" {
		t.Fatalf("health = %+v, %v", health, err)
	}

	res, err := client.Execute(t.Context(), Request{
		Code:  "print(1)",
		Files: []File{{Path: "Lab/data.csv", Data: []byte("x\n1\n")}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK || res.Stdout != "1\n" || len(res.Outputs) != 2 || len(res.OmittedOutputs) != 3 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if string(res.Result) != `{"factorial":15511210043330985984000000,"id":9007199254740993}` {
		t.Errorf("result: %s", res.Result)
	}
	if !res.Outputs[0].IsImage() || res.Outputs[0].Width != 12 || res.Outputs[0].Height != 8 {
		t.Errorf("unexpected image output: %+v", res.Outputs[0])
	}
	if res.Outputs[1].IsImage() || res.Outputs[1].MIMEType != "text/csv" || string(res.Outputs[1].Data) != "a,b\n1,2\n" {
		t.Errorf("unexpected csv output: %+v", res.Outputs[1])
	}
}

// All files that a script may return arrive, also when each is as large as it may be.
func TestTheLargestOutputsFit(t *testing.T) {
	pad := func(head []byte, size int) string {
		return base64.StdEncoding.EncodeToString(append(head, bytes.Repeat([]byte("x"), size-len(head))...))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		resp := wireResponse{OK: true}
		for i := range MaxImageOutputs {
			resp.Outputs = append(resp.Outputs, wireOutput{Name: fmt.Sprintf("%d.png", i), Data: pad(samplePNG(t, 2, 2), MaxImageBytes)})
		}
		for i := range MaxDataOutputs {
			resp.Outputs = append(resp.Outputs, wireOutput{Name: fmt.Sprintf("%d.csv", i), Data: pad(nil, MaxDataBytes)})
		}
		if err := json.MarshalWrite(w, resp); err != nil {
			t.Error(err)
		}
	}))
	defer srv.Close()
	client, err := New(Config{URL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	res, err := client.Execute(t.Context(), Request{Code: "print(1)"})
	if err != nil || len(res.Outputs) != MaxImageOutputs+MaxDataOutputs {
		t.Fatalf("%d outputs, omitted %v: %v", len(res.Outputs), res.OmittedOutputs, err)
	}
}

// A script that waits for another one keeps its whole time, because it is not sent before.
func TestScriptsTakeTurns(t *testing.T) {
	var running, sent atomic.Int32
	started, finish := make(chan struct{}, 3), make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if running.Add(1) > 1 {
			t.Error("two scripts were sent at once")
		}
		defer running.Add(-1)
		sent.Add(1)
		started <- struct{}{}
		<-finish
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	client, err := New(Config{URL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	var all sync.WaitGroup
	for range 2 {
		all.Go(func() {
			if res, err := client.Execute(t.Context(), Request{Code: "print(1)"}); err != nil || !res.OK {
				t.Errorf("%+v, %v", res, err)
			}
		})
	}
	<-started
	// One that is stopped while it waits is never sent.
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if _, err := client.Execute(ctx, Request{Code: "print(2)"}); !errors.Is(err, context.Canceled) {
		t.Errorf("stopped: %v", err)
	}
	close(finish)
	all.Wait()
	if sent.Load() != 2 {
		t.Errorf("%d scripts were sent", sent.Load())
	}
}

func TestUnixSocketWithRealPythonSidecar(t *testing.T) {
	py, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("python3 not installed")
	}
	script, err := filepath.Abs("../../sandbox/server.py")
	if err != nil {
		t.Fatal(err)
	}
	// macOS AF_UNIX socket paths are limited to 104 bytes.
	sockDir, err := os.MkdirTemp("", "fsb")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(sockDir) })
	sockPath := filepath.Join(sockDir, "s.sock")
	workDir := filepath.Join(sockDir, "work")

	cmd := exec.CommandContext(t.Context(), py, script)
	cmd.Env = append(os.Environ(),
		"SANDBOX_SOCKET="+sockPath,
		"SANDBOX_WORK_DIR="+workDir,
		"SANDBOX_TIMEOUT=5",
	)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})

	// Wait until socket accepts connections.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		conn, dialErr := net.DialTimeout("unix", sockPath, 100*time.Millisecond)
		if dialErr == nil {
			conn.Close()
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	client, err := New(Config{URL: "unix://" + sockPath, Timeout: 5 * time.Second})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()

	if _, err := client.Health(t.Context()); err != nil {
		t.Fatalf("real sidecar health failed: %v", err)
	}
	pic := samplePNG(t, 6, 4)
	res, err := client.Execute(t.Context(), Request{
		Files: []File{{Path: "exp.csv", Data: []byte("v\n2\n4\n6\n")}},
		Code: "import csv, json, base64\n" +
			"with open('inputs/exp.csv') as f:\n" +
			"    vals = [float(r['v']) for r in csv.DictReader(f)]\n" +
			"mean = sum(vals) / len(vals)\n" +
			"print(f'mean={mean:.1f}')\n" +
			"open('outputs/result.json', 'w').write(json.dumps({'mean': mean}))\n" +
			"open('outputs/out.csv', 'w').write('mean\\n4.0\\n')\n" +
			"open('outputs/fig.png', 'wb').write(base64.b64decode('" + base64.StdEncoding.EncodeToString(pic) + "'))\n",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK || strings.TrimSpace(res.Stdout) != "mean=4.0" {
		t.Fatalf("unexpected res: %+v", res)
	}
	if len(res.Outputs) != 2 || res.Outputs[0].Name != "fig.png" || res.Outputs[0].Width != 6 || res.Outputs[1].Name != "out.csv" {
		t.Fatalf("unexpected outputs: %+v", res.Outputs)
	}
}
