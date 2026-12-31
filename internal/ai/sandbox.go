package ai

import (
	"context"
	"crypto/rand"
	"encoding/json/v2"
	"errors"
	"fmt"
	"slices"
	"strings"

	"folio/internal/offset"
	"folio/internal/sandbox"
	"folio/internal/tools"
)

const (
	maxPurposeBytes   = 200
	maxActivityCode   = 32 << 10
	maxActivityOutput = 8 << 10
)

type pythonArgs struct {
	Code    string   `json:"code" jsonschema:"Python 3 script to run in the offline sandbox"`
	Files   []string `json:"files,omitempty" jsonschema:"Optional vault file paths mounted read-only under inputs/<path>"`
	Purpose string   `json:"purpose,omitempty" jsonschema:"Short label shown in activity, e.g. Paired t-test on data.csv"`
}

var runPython = tools.Define(tools.Tool{
	Name: "run_python",
	Description: "Run stateless Python 3 in an isolated offline sandbox (numpy, scipy, pandas, sympy, statsmodels, matplotlib, openpyxl). " +
		"Pass vault file paths in files to mount read-only under inputs/<path>. Save plots to outputs/<name>.png (shown back to inspect), " +
		"data files to outputs/<name>.csv|.tsv|.json|.txt, or structured JSON to outputs/result.json. Persist outputs with save_file.",
	Activity: "Running Python…",
	Did:      "Ran Python",
	Needs:    []tools.Scope{tools.Read},
}, func(_ *tools.Call, in pythonArgs) (tools.Fields, error) {
	if strings.TrimSpace(in.Code) == "" || strings.ContainsRune(in.Code, 0) || len(in.Code) > sandbox.MaxCodeBytes {
		return nil, problem("invalid_arguments", fmt.Sprintf("Give non-empty UTF-8 Python code up to %d bytes.", sandbox.MaxCodeBytes))
	}
	if len(in.Files) > sandbox.MaxInputFiles {
		return nil, problem("invalid_arguments", fmt.Sprintf("Pass at most %d files in one run.", sandbox.MaxInputFiles))
	}
	if len(in.Purpose) > maxPurposeBytes || strings.ContainsRune(in.Purpose, 0) {
		return nil, problem("invalid_arguments", "Keep purpose under 200 bytes.")
	}
	return tools.Fields{"python": in}, nil
})

func (w *work) runPython(ctx context.Context, c *tools.Call, in pythonArgs) (tools.Fields, []received, error) {
	if w.sandbox == nil {
		return nil, nil, problem("unavailable", "The Python computation sandbox is not configured.")
	}
	files, mounted, err := w.readSandboxInputs(c, in.Files)
	if err != nil {
		return nil, nil, err
	}
	res, err := w.sandbox.Execute(ctx, sandbox.Request{Code: in.Code, Files: files})
	if err != nil {
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		if errors.Is(err, sandbox.ErrUnavailable) {
			return nil, nil, problem("unavailable", "The Python computation sandbox is unavailable right now: "+err.Error()+". Tell the owner if they need computation.")
		}
		return nil, nil, problem("no_result", "The sandbox works, but gave no result for this: "+err.Error()+". Try it in another way.")
	}
	fields := tools.Fields{
		"ok":         res.OK,
		"exitCode":   res.ExitCode,
		"durationMs": res.DurationMS,
	}
	if res.TimedOut {
		fields["timedOut"] = true
	}
	if res.Stdout != "" {
		fields["stdout"] = res.Stdout
	}
	if res.StdoutTruncated {
		fields["stdoutTruncated"] = true
	}
	if res.Stderr != "" {
		fields["stderr"] = res.Stderr
	}
	if res.StderrTruncated {
		fields["stderrTruncated"] = true
	}
	if len(res.Result) > 0 {
		fields["result"] = res.Result
	}
	if len(mounted) > 0 {
		fields["mountedFiles"] = mounted
	}
	if len(res.OmittedOutputs) > 0 {
		fields["omittedOutputs"] = res.OmittedOutputs
	}

	var got []received
	var pictures []tools.Fields
	var dataFiles []tools.Fields
	hasImages := false
	for _, out := range res.Outputs {
		id := strings.ToLower(rand.Text()[:8])
		got = append(got, received{ID: id, Data: out.Data, Name: out.Name, Type: out.MIMEType})
		if out.IsImage() {
			hasImages = true
			pictures = append(pictures, tools.Fields{
				"picture": id,
				"name":    out.Name,
				"width":   out.Width,
				"height":  out.Height,
			})
		} else {
			dataFiles = append(dataFiles, tools.Fields{
				"file":     id,
				"name":     out.Name,
				"mimeType": out.MIMEType,
				"bytes":    len(out.Data),
			})
		}
	}
	if hasImages && w.unseen != "" {
		fields["shown"] = "Not shown, because " + w.unseen
	}
	if len(pictures) > 0 {
		fields["pictures"] = pictures
	}
	if len(dataFiles) > 0 {
		fields["files"] = dataFiles
	}
	return fields, got, nil
}

// readSandboxInputs reads requested vault files under the read lock, enforcing
// linkOnly restrictions and total byte limits before calling the sandbox sidecar.
func (w *work) readSandboxInputs(c *tools.Call, refs []string) ([]sandbox.File, []string, error) {
	if len(refs) == 0 {
		return nil, nil, nil
	}
	defer w.readDesk()()
	var files []sandbox.File
	var mounted []string
	var total int64
	for _, ref := range refs {
		ref = strings.TrimSpace(ref)
		if ref == "" {
			return nil, nil, problem("invalid_arguments", "Each file path must be non-empty.")
		}
		remaining := int64(sandbox.MaxInputTotalBytes) - total
		if remaining <= 0 {
			return nil, nil, problem("too_large", fmt.Sprintf("Input files exceed the %d MiB per-run limit.", sandbox.MaxInputTotalBytes>>20))
		}
		resolved, data, err := c.ReadFileBytes(ref, remaining)
		if err != nil {
			return nil, nil, err
		}
		if slices.Contains(mounted, resolved) {
			continue
		}
		total += int64(len(data))
		if total > sandbox.MaxInputTotalBytes {
			return nil, nil, problem("too_large", fmt.Sprintf("Input files exceed the %d MiB per-run limit.", sandbox.MaxInputTotalBytes>>20))
		}
		mounted = append(mounted, resolved)
		files = append(files, sandbox.File{Path: resolved, Data: data})
	}
	return files, mounted, nil
}

func (w *work) pythonActivity(call toolCall, r result) (Activity, bool) {
	var args pythonArgs
	_ = json.Unmarshal([]byte(call.Function.Arguments), &args)
	purpose := strings.TrimSpace(args.Purpose)
	if r.Failed {
		var problem struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		}
		_ = json.Unmarshal([]byte(r.Content), &problem)
		if problem.Code != "unavailable" && problem.Code != "no_result" {
			return Activity{}, false
		}
		return Activity{
			Kind:  ActivityKindCode,
			Text:  runPython.Did,
			Query: purpose,
			Note:  "Failed",
			Code: &CodeRun{
				Code:   shorten(args.Code, maxActivityCode),
				Stderr: shorten(problem.Message, maxActivityOutput),
			},
		}, true
	}
	var out struct {
		ExitCode     int      `json:"exitCode"`
		TimedOut     bool     `json:"timedOut"`
		DurationMS   int      `json:"durationMs"`
		Stdout       string   `json:"stdout"`
		Stderr       string   `json:"stderr"`
		MountedFiles []string `json:"mountedFiles"`
	}
	_ = json.Unmarshal([]byte(r.Content), &out)
	files := out.MountedFiles
	if len(files) == 0 && len(args.Files) > 0 {
		files = args.Files
	}
	return Activity{
		Kind:  ActivityKindCode,
		Text:  runPython.Did,
		Query: purpose,
		Code: &CodeRun{
			Code:       shorten(args.Code, maxActivityCode),
			Files:      files,
			Stdout:     shorten(out.Stdout, maxActivityOutput),
			Stderr:     endOf(out.Stderr, maxActivityOutput),
			ExitCode:   out.ExitCode,
			TimedOut:   out.TimedOut,
			DurationMS: out.DurationMS,
		},
	}, true
}

// endOf shortens an error output, which has its reason in the last lines.
func endOf(text string, size int) string {
	if len(text) <= size {
		return text
	}
	return "…" + offset.Right(text, size-len("…"))
}
