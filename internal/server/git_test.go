package server

import (
	"testing"

	"folio/internal/backup"
)

func TestGitRoutes(t *testing.T) {
	a := newApp(t)
	a.call("GET", "/api/git/status", "", 401)
	a.signIn(false)
	a.createNote("Note.md", "text")
	if s := decode[backup.Status](t, a.call("GET", "/api/git/status", "", 200)); s.Mode != backup.ModeLocal || !s.Pending || len(s.Commits) != 0 {
		t.Fatalf("before the first checkpoint: %+v", s)
	}
	if s := decode[backup.Status](t, a.call("POST", "/api/git/sync", `{"confirm":false}`, 200)); s.Pending || len(s.Commits) != 1 || s.Error != "" {
		t.Fatalf("after a checkpoint: %+v", s)
	}
	a.call("POST", "/api/git/sync", `{"force":true}`, 400)
}

func TestFailedGitSync(t *testing.T) {
	a := appWith(t, backup.Config{Mode: backup.ModeBackup, URL: "http://not-https.example/notes.git"})
	a.signIn(false)
	a.call("POST", "/api/git/sync", `{}`, 409)
	if s := decode[backup.Status](t, a.call("GET", "/api/git/status", "", 200)); s.Error == "" {
		t.Fatalf("no reason in the status: %+v", s)
	}
}
