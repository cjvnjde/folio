package ai

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json/v2"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"

	"folio/internal/sandbox"
	"folio/internal/vault"
)

type fakeSandboxReq struct {
	Code  string `json:"code"`
	Files []struct {
		Path string `json:"path"`
		Data string `json:"data"`
	} `json:"files"`
}

func withSandbox(t *testing.T, s *Service, fn func(fakeSandboxReq) (int, map[string]any)) *atomic.Int32 {
	t.Helper()
	calls := new(atomic.Int32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/healthz" {
			w.Write([]byte(`{"ok":true}`))
			return
		}
		if r.URL.Path != "/execute" {
			w.WriteHeader(404)
			return
		}
		calls.Add(1)
		var req fakeSandboxReq
		if err := json.UnmarshalRead(r.Body, &req); err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		status, body := fn(req)
		w.WriteHeader(status)
		data, _ := json.Marshal(body)
		w.Write(data)
	}))
	t.Cleanup(srv.Close)
	client, err := sandbox.New(sandbox.Config{URL: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	s.sandbox = client
	return calls
}

func TestSandboxDisabledByDefault(t *testing.T) {
	var offeredRun, offeredSave, sawPolicy bool
	_, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		offeredRun = in.offers("run_python")
		offeredSave = in.offers("save_file")
		sawPolicy = strings.Contains(in.Messages[0].Content, "# Python sandbox")
		sendChunks(w, "ok")
	})
	if _, e := runEvents(t, mux, snapshot("off", "hello")); e.Error != "" {
		t.Fatal(e.Error)
	}
	if offeredRun || offeredSave || sawPolicy {
		t.Fatalf("sandbox leaked when disabled: run=%v save=%v policy=%v", offeredRun, offeredSave, sawPolicy)
	}
}

func TestRunPythonPlotsDataFilesAndSaveFile(t *testing.T) {
	plot := pngOf(t, 8, 6)
	csvOut := []byte("metric,value\nmean,4.5\n")
	var receivedCSV string
	var plotID, csvID string
	step := 0

	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		last := in.Messages[len(in.Messages)-1]
		switch step++; step {
		case 1:
			if !in.offers("run_python") || !in.offers("save_file") {
				t.Errorf("missing sandbox tools: run=%v save=%v", in.offers("run_python"), in.offers("save_file"))
			}
			if !strings.Contains(in.Messages[0].Content, "# Python sandbox") {
				t.Error("missing sandbox policy in instructions")
			}
			sendTool(w, "1", "run_python", `{"code":"import pandas\nprint('mean=4.5')","files":["Lab/data.csv"],"purpose":"Compute mean and plot"}`)
		case 2:
			var res struct {
				OK           bool `json:"ok"`
				MountedFiles []string
				Pictures     []struct {
					Picture string
					Name    string
					Width   int
					Height  int
				}
				Files []struct {
					File     string
					Name     string
					MIMEType string
				}
			}
			if err := json.Unmarshal([]byte(in.results()[0]), &res, json.MatchCaseInsensitiveNames(true)); err != nil {
				t.Fatalf("bad run_python result %s: %v", in.results()[0], err)
			}
			if !res.OK || len(res.Pictures) != 1 || len(res.Files) != 1 {
				t.Fatalf("unexpected run_python result: %+v", res)
			}
			plotID, csvID = res.Pictures[0].Picture, res.Files[0].File
			if last.Content != "Picture "+plotID+":" || !slices.Equal(last.Pictures, []string{dataURL("image/png", plot)}) {
				t.Errorf("model did not receive plot as vision image: %+v", last)
			}
			// Save both the plot and the generated CSV (verifying .csv suffix is not doubled).
			sendCalls(w, []toolCall{
				toolCallOf("2", "save_file", `{"from":"`+plotID+`","name":"Paired plot"}`),
				toolCallOf("3", "save_file", `{"from":"`+csvID+`","name":"summary.csv"}`),
				toolCallOf("4", "attach_file", `{"id":"Main.md","fileId":"assets/Paired plot.png","embed":true}`),
			})
		default:
			if got := in.results(); !strings.Contains(got[1], `"path":"assets/Paired plot.png"`) || !strings.Contains(got[2], `"path":"assets/summary.csv"`) {
				t.Errorf("unexpected save_file results: %v", got)
			}
			sendChunks(w, "Mean is 4.5.")
		}
	})

	if _, err := store.Apply(vault.Operation{
		Kind: vault.OpKindAsset, OpID: "csv", EntityID: "csv1", Path: "Lab/data.csv",
		Data: []byte("x\n4\n5\n"), DeviceID: "test", DeviceSequence: 1,
	}); err != nil {
		t.Fatal(err)
	}

	calls := withSandbox(t, s, func(req fakeSandboxReq) (int, map[string]any) {
		if len(req.Files) == 1 && req.Files[0].Path == "Lab/data.csv" {
			raw, _ := base64.StdEncoding.DecodeString(req.Files[0].Data)
			receivedCSV = string(raw)
		}
		return 200, map[string]any{
			"ok":         true,
			"exitCode":   0,
			"durationMs": 145,
			"stdout":     "mean=4.5\n",
			"result":     map[string]any{"mean": 4.5},
			"outputs": []map[string]any{
				{"name": "plot.png", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(plot), "size": len(plot)},
				{"name": "summary.csv", "mimeType": "text/csv", "data": base64.StdEncoding.EncodeToString(csvOut), "size": len(csvOut)},
			},
		}
	})

	_, final := runEvents(t, mux, snapshot("py-ok", "Analyze Lab/data.csv"))
	if final.Error != "" || calls.Load() != 1 {
		t.Fatalf("calls=%d final=%+v", calls.Load(), final)
	}
	if receivedCSV != "x\n4\n5\n" {
		t.Fatalf("sandbox received %q", receivedCSV)
	}
	if !bytes.Equal(contentOf(t, store, "assets/Paired plot.png"), plot) {
		t.Error("saved plot bytes mismatch")
	}
	if !bytes.Equal(contentOf(t, store, "assets/summary.csv"), csvOut) {
		t.Error("saved csv bytes mismatch")
	}
	if len(final.Activity) < 3 {
		t.Fatalf("expected code + save activities, got %+v", final.Activity)
	}
	codeAct := final.Activity[0]
	if codeAct.Kind != ActivityKindCode || codeAct.Text != "Ran Python" || codeAct.Query != "Compute mean and plot" || codeAct.Code == nil {
		t.Fatalf("unexpected code activity: %+v", codeAct)
	}
	if !slices.Equal(codeAct.Code.Files, []string{"Lab/data.csv"}) || codeAct.Code.Stdout != "mean=4.5\n" || codeAct.Code.DurationMS != 145 {
		t.Errorf("unexpected CodeRun details: %+v", codeAct.Code)
	}
}

func TestRunPythonBlocksLinkOnlyAndExcludesTasksAndHelpers(t *testing.T) {
	var toolResult string
	step := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "run_python", `{"code":"print(open('inputs/Secret.md').read())","files":["Secret.md"]}`)
		default:
			toolResult = in.results()[0]
			sendChunks(w, "Cannot read link-only file.")
		}
	})
	if _, err := store.Apply(vault.Operation{
		Kind: vault.OpKindCreate, OpID: "sec", EntityID: "secret", Path: "Secret.md",
		Text: "top secret value", DeviceID: "test", DeviceSequence: 1,
	}); err != nil {
		t.Fatal(err)
	}
	calls := withSandbox(t, s, func(fakeSandboxReq) (int, map[string]any) {
		t.Error("sandbox must never be called for linkOnly files")
		return 200, map[string]any{"ok": true}
	})

	q := snapshot("link-only", "Check Secret.md")
	q.LinkIDs = []string{"secret"}
	_, final := runEvents(t, mux, q)
	if calls.Load() != 0 {
		t.Fatal("sandbox was invoked despite linkOnly")
	}
	if !strings.Contains(toolResult, "link_only") {
		t.Fatalf("expected link_only error, got %s", toolResult)
	}
	if len(final.Activity) != 0 {
		t.Errorf("blocked link_only call should not emit activity: %+v", final.Activity)
	}

	// Scheduled tasks and helpers must never get run_python or save_file.
	w := prepared(t, s, snapshot("scope", "hi"))
	w.role = ModelRoleCheap
	if _, ok := w.tool("run_python"); ok {
		t.Error("helper got run_python")
	}
	if _, ok := w.tool("save_file"); ok {
		t.Error("helper got save_file")
	}
	w.role, w.target = "", &target{}
	if _, ok := w.tool("run_python"); ok {
		t.Error("scheduled task got run_python")
	}
	if _, ok := w.tool("save_file"); ok {
		t.Error("scheduled task got save_file")
	}
}

func TestRunPythonRecordsFailedAndRetryRunsSeparately(t *testing.T) {
	step := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "run_python", `{"code":"1/0","purpose":"Fit curve"}`)
		case 2:
			if !strings.Contains(in.results()[0], "ZeroDivisionError") {
				t.Errorf("expected stderr in tool result: %s", in.results()[0])
			}
			sendTool(w, "2", "run_python", `{"code":"print(2)","purpose":"Fit curve"}`)
		default:
			sendChunks(w, "Result is 2.")
		}
	})
	attempt := 0
	withSandbox(t, s, func(fakeSandboxReq) (int, map[string]any) {
		attempt++
		if attempt == 1 {
			return 200, map[string]any{"ok": false, "exitCode": 1, "durationMs": 55, "stderr": strings.Repeat("A warning.\n", 2000) + "ZeroDivisionError: division by zero"}
		}
		return 200, map[string]any{"ok": true, "exitCode": 0, "durationMs": 40, "stdout": "2\n"}
	})

	_, final := runEvents(t, mux, snapshot("retry", "Fit"))
	if final.Error != "" || len(final.Activity) != 2 {
		t.Fatalf("expected 2 distinct code activities (no dedup), got %+v", final.Activity)
	}
	if final.Activity[0].Code.ExitCode != 1 || !strings.Contains(final.Activity[0].Code.Stderr, "ZeroDivisionError") {
		t.Errorf("first activity wrong: %+v", final.Activity[0])
	}
	if final.Activity[1].Code.ExitCode != 0 || final.Activity[1].Code.Stdout != "2\n" {
		t.Errorf("second activity wrong: %+v", final.Activity[1])
	}
}

func TestRunPythonSurvivesRestartWithoutRerunning(t *testing.T) {
	plot := pngOf(t, 6, 4)
	waiting := make(chan struct{})
	var plotID string
	step := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, r *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "run_python", `{"code":"print('ok')","purpose":"Make chart"}`)
		case 2:
			var res struct {
				Pictures []struct{ Picture string }
			}
			_ = json.Unmarshal([]byte(in.results()[0]), &res, json.MatchCaseInsensitiveNames(true))
			plotID = res.Pictures[0].Picture
			// Pause on the second provider call so Folio can restart mid-run.
			close(waiting)
			<-r.Context().Done()
		case 3:
			sendTool(w, "2", "save_file", `{"from":"`+plotID+`","name":"Recovered plot"}`)
		default:
			sendChunks(w, "Saved after restart.")
		}
	})
	calls := withSandbox(t, s, func(fakeSandboxReq) (int, map[string]any) {
		return 200, map[string]any{
			"ok":         true,
			"exitCode":   0,
			"durationMs": 80,
			"stdout":     "ok\n",
			"outputs": []map[string]any{
				{"name": "chart.png", "mimeType": "image/png", "data": base64.StdEncoding.EncodeToString(plot), "size": len(plot)},
			},
		}
	})

	call(t, mux, "POST", "/api/ai/runs", snapshot("restart-py", "Chart"), 200)
	<-waiting
	_, fresh := restarted(t, s, store)
	final := followed(t, fresh, "restart-py")
	if final.Error != "" || final.Reply != "Saved after restart." {
		t.Fatalf("final = %+v", final)
	}
	if calls.Load() != 1 {
		t.Fatalf("sandbox ran %d times across restart, want 1", calls.Load())
	}
	if !bytes.Equal(contentOf(t, store, "assets/Recovered plot.png"), plot) {
		t.Error("plot saved after restart did not match")
	}
	if len(final.Activity) < 2 || final.Activity[0].Kind != ActivityKindCode || final.Activity[0].Code.Stdout != "ok\n" {
		t.Fatalf("expected replayed code activity, got %+v", final.Activity)
	}
}

func TestRunPythonReadsStagedDraftAndZip(t *testing.T) {
	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	f, err := zw.Create("nested/values.csv")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Write([]byte("k\n9\n"))
	_ = zw.Close()

	var sawNote, sawZip string
	step := 0
	s, store, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "run_python", `{"code":"print('ok')","files":["Main.md","assets/pack.zip/nested/values.csv"],"purpose":"Check draft and archive"}`)
		default:
			sendChunks(w, "Done.")
		}
	})
	if _, err := store.Apply(vault.Operation{
		Kind: vault.OpKindAsset, OpID: "zip1", EntityID: "zip1", Path: "assets/pack.zip",
		Data: zipBuf.Bytes(), DeviceID: "test", DeviceSequence: 1,
	}); err != nil {
		t.Fatal(err)
	}
	withSandbox(t, s, func(req fakeSandboxReq) (int, map[string]any) {
		for _, item := range req.Files {
			raw, _ := base64.StdEncoding.DecodeString(item.Data)
			switch item.Path {
			case "Main.md":
				sawNote = string(raw)
			case "assets/pack.zip/nested/values.csv":
				sawZip = string(raw)
			}
		}
		return 200, map[string]any{"ok": true, "exitCode": 0, "durationMs": 20, "stdout": "ok\n"}
	})

	// Unsaved editor text differs from saved vault text ("one two").
	_, final := runEvents(t, mux, snapshot("staged-zip", "unsaved draft text"))
	if final.Error != "" {
		t.Fatal(final.Error)
	}
	if sawNote != "unsaved draft text" || sawZip != "k\n9\n" {
		t.Fatalf("sawNote=%q sawZip=%q", sawNote, sawZip)
	}
}

func TestRunPythonHandlesUnavailableSandbox(t *testing.T) {
	var toolResult string
	step := 0
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		switch step++; step {
		case 1:
			sendTool(w, "1", "run_python", `{"code":"print(1)","purpose":"Compute"}`)
		default:
			toolResult = in.results()[0]
			sendChunks(w, "Sandbox is unavailable.")
		}
	})
	client, err := sandbox.New(sandbox.Config{URL: "http://127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	s.sandbox = client

	_, final := runEvents(t, mux, snapshot("down", "Compute"))
	if final.Error != "" || !strings.Contains(toolResult, "unavailable") {
		t.Fatalf("toolResult=%s final=%+v", toolResult, final)
	}
	if len(final.Activity) != 1 || final.Activity[0].Kind != ActivityKindCode || final.Activity[0].Note != "Failed" {
		t.Fatalf("expected failed code activity, got %+v", final.Activity)
	}
}

func TestRunPythonTellsAFaultFromAnUnavailableSandbox(t *testing.T) {
	var toolResult string
	s, _, mux := fixture(t, func(w http.ResponseWriter, _ *http.Request, in providerInput) {
		if len(in.results()) == 0 {
			sendTool(w, "1", "run_python", `{"code":"print(1)","purpose":"Compute"}`)
			return
		}
		toolResult = in.results()[0]
		sendChunks(w, "That didn't work.")
	})
	withSandbox(t, s, func(fakeSandboxReq) (int, map[string]any) {
		return 500, map[string]any{"error": "sandbox execution error"}
	})
	_, final := runEvents(t, mux, snapshot("fault", "Compute"))
	if strings.Contains(toolResult, "unavailable") || !strings.Contains(toolResult, "sandbox execution error") {
		t.Errorf("the model learns %s", toolResult)
	}
	if len(final.Activity) != 1 || final.Activity[0].Note != "Failed" {
		t.Errorf("the owner sees %+v", final.Activity)
	}
}
