package bridge

import "testing"

func TestGitTools(t *testing.T) {
	w := newWorkspace(t)
	operator := w.client(t, "operator")
	status := func(out map[string]any) map[string]any { return out["status"].(map[string]any) }
	if s := status(call(t, operator, "git_status", struct{}{}, "")); s["mode"] != "local" || s["pending"] != true {
		t.Fatal(s)
	}
	if s := status(call(t, operator, "git_sync", syncArgs{}, "")); s["pending"] != false || len(s["commits"].([]any)) != 1 {
		t.Fatal(s)
	}
	for _, tool := range []string{"git_status", "git_sync"} {
		if out := call(t, w.client(t, "editor"), tool, struct{}{}, "insufficient_scope"); out["requiredScope"] != "git" {
			t.Fatal(out)
		}
	}
}
