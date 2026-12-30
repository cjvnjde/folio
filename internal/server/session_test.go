package server

import (
	"bytes"
	"log"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

func TestSignIn(t *testing.T) {
	a := newApp(t)
	for _, remember := range []bool{false, true} {
		cookies := a.signIn(remember).Result().Cookies()
		if len(cookies) != 2 {
			t.Fatal("expected session and device cookies")
		}
		for _, c := range cookies {
			if c.Name == sessionCookie && (c.MaxAge > 0) != remember {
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

// A browser that hears it is signed out stops syncing and asks for the password.
func TestUnreadableSessionIsNotSignedOut(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	a := signedIn(t)
	if _, err := a.store.DB().Exec(`ALTER TABLE folio_sessions RENAME TO unreadable`); err != nil {
		t.Fatal(err)
	}
	a.call("GET", "/api/session", "", 503)
	if !strings.Contains(logged.String(), "session: ") {
		t.Fatalf("logged %q", &logged)
	}
	if _, err := a.store.DB().Exec(`ALTER TABLE unreadable RENAME TO folio_sessions`); err != nil {
		t.Fatal(err)
	}
	a.call("GET", "/api/session", "", 200)
}

func TestSigningInAgainEndsTheOldSession(t *testing.T) {
	a := signedIn(t)
	old, device := *a, a.device
	a.signIn(false)
	if a.device != device {
		t.Fatal("the same browser became another device")
	}
	a.call("GET", "/api/session", "", 200)
	old.call("GET", "/api/session", "", 401)
}

func TestSignOut(t *testing.T) {
	for _, tc := range []struct {
		name, route string
		other       int // what another signed-in browser gets afterwards
	}{
		{"this browser", "/api/session", 200},
		{"every browser", "/api/session?all=1", 401},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a := newApp(t)
			other := *a
			other.signIn(true)
			a.signIn(true)
			for _, c := range a.call("DELETE", tc.route, "", 200).Result().Cookies() {
				if c.Name != sessionCookie || c.Value != "" || c.MaxAge >= 0 {
					t.Errorf("left %s in the browser", c.Name)
				}
			}
			a.call("GET", "/api/session", "", 401)
			other.call("GET", "/api/session", "", tc.other)
		})
	}
}

func TestGuessingIsSlowedDown(t *testing.T) {
	a := newApp(t)
	logins := &a.handler.(*Server).logins
	for range 7 {
		logins.failed(time.Now())
	}
	wrong := encode(t, LoginRequest{Password: "not the password"})
	right := encode(t, LoginRequest{Password: testPassword})
	a.call("POST", "/api/session", wrong, 401)
	if w := a.call("POST", "/api/session", right, 429); w.Header().Get("Retry-After") != "60" {
		t.Fatal("did not say when to try again")
	}
	for i := range logins.failures {
		logins.failures[i] = time.Now().Add(-time.Minute - time.Second)
	}
	a.call("POST", "/api/session", right, 200)
	if len(logins.failures) != 0 {
		t.Fatal("the right password left the count of wrong ones")
	}
}

func TestProviderPasswordReauthSharesLoginThrottle(t *testing.T) {
	a := signedIn(t)
	logins := &a.handler.(*Server).logins
	for range 7 {
		logins.failed(time.Now())
	}
	body := `{"name":"openrouter","url":"https://openrouter.ai/api/v1","key":"sk-test","password":"wrong"}`
	a.call("POST", "/api/ai/providers", body, 401)
	if w := a.call("POST", "/api/ai/providers", strings.Replace(body, `"wrong"`, `"`+testPassword+`"`, 1), 429); w.Header().Get("Retry-After") != "60" {
		t.Fatal("provider re-auth did not share the login throttle")
	}
	logins.reset()
	a.call("POST", "/api/ai/providers", strings.Replace(body, `"wrong"`, `"`+testPassword+`"`, 1), 200)
}
