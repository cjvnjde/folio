package server

import (
	"net/http"
	"testing"
)

func TestSignIn(t *testing.T) {
	a := newApp(t)
	for _, remember := range []bool{false, true} {
		cookies := a.signIn(remember).Result().Cookies()
		if len(cookies) != 2 {
			t.Fatal("expected session and device cookies")
		}
		for _, c := range cookies {
			if c.Name == cookieName && (c.MaxAge > 0) != remember {
				t.Fatal("session persistence did not match the sign-in choice")
			}
			if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode {
				t.Fatal("unsafe cookies")
			}
		}
		if s := decode[Session](t, a.call("GET", "/api/session", "", 200)); s.DeviceID == "" || s.DeviceID != a.device || s.VaultName != "private" || s.UploadLimit != 1024 {
			t.Fatalf("session: %+v", s)
		}
	}
}

func TestExpiredSessionKeepsTheDevice(t *testing.T) {
	a := signedIn(t)
	device := a.device
	if _, err := a.store.DB().Exec(`UPDATE folio_sessions SET expires=0`); err != nil {
		t.Fatal(err)
	}
	a.call("GET", "/api/tree", "", 401)
	a.signIn(true)
	if a.device != device {
		t.Fatal("expired login orphaned pending edits")
	}
}

func TestResetPassword(t *testing.T) {
	a := signedIn(t)
	if err := ResetPassword(a.store.DB(), "a new temporary test phrase"); err != nil {
		t.Fatal(err)
	}
	a.call("GET", "/api/tree", "", 401)
	a.call("POST", "/api/session", encode(t, LoginRequest{Password: testPassword}), 401)
	a.call("POST", "/api/session", encode(t, LoginRequest{Password: "a new temporary test phrase"}), 200)
}
