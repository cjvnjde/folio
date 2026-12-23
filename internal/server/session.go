package server

import (
	"log"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"folio/internal/wire"
)

const (
	sessionCookie = "folio_session"
	deviceCookie  = "folio_device"
)

// login trades the owner's password for a session.
func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var in LoginRequest
	if !wire.Read(w, r, &in, 8192) {
		return
	}
	// One check at a time: each takes 64 MiB and a good part of a second.
	s.logins.Lock()
	defer s.logins.Unlock()
	now := time.Now()
	if s.logins.tooMany(now) {
		w.Header().Set("Retry-After", "60")
		wire.Fail(w, http.StatusTooManyRequests, "Too many attempts. Wait a minute.")
		return
	}
	ok, err := s.auth.checkOwner(in.Password)
	if err != nil {
		log.Print("login: ", err)
		wire.Fail(w, http.StatusServiceUnavailable, "Owner unavailable")
		return
	}
	if !ok {
		s.logins.failed(now)
		wire.Fail(w, http.StatusUnauthorized, "Incorrect password")
		return
	}
	s.logins.reset()
	started, err := s.auth.startSession(cookie(r, sessionCookie), cookie(r, deviceCookie), now)
	if err != nil {
		log.Print("login: ", err)
		wire.Fail(w, http.StatusServiceUnavailable, "Session unavailable")
		return
	}
	s.setCookie(w, deviceCookie, started.deviceToken, 365*24*time.Hour)
	var age time.Duration // until the browser closes
	if in.Remember {
		age = sessionLifetime
	}
	s.setCookie(w, sessionCookie, started.token, age)
	wire.Write(w, http.StatusOK, s.describe(started.device))
}

func (s *Server) session(w http.ResponseWriter, r *http.Request) {
	wire.Write(w, http.StatusOK, s.describe(deviceID(r)))
}

// describe tells a signed-in device who it is and how this server is set up.
func (s *Server) describe(device string) Session {
	return Session{
		VaultID: s.auth.vaultID, OwnerID: s.auth.ownerID, DeviceID: device,
		VaultName: s.cfg.VaultName, ServerTime: time.Now().UTC(), AI: s.ai.Config(),
		Theme: s.cfg.Theme, VimMode: s.cfg.VimMode, Assets: s.cfg.Assets, UploadLimit: s.cfg.UploadLimit,
	}
}

// logout ends this browser's session, or with ?all=1 every session.
func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	end := func() error { return s.auth.endSession(cookie(r, sessionCookie)) }
	if r.URL.Query().Get("all") == "1" {
		end = s.auth.endAllSessions
	}
	if err := end(); err != nil {
		wire.Fail(w, http.StatusServiceUnavailable, "Could not revoke session")
		return
	}
	s.setCookie(w, sessionCookie, "", -time.Second)
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}

func cookie(r *http.Request, name string) string {
	c, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return c.Value
}

// setCookie stores a value that only this server gets to see. An age of zero
// lasts until the browser closes, and a negative one deletes the cookie.
func (s *Server) setCookie(w http.ResponseWriter, name, value string, age time.Duration) {
	http.SetCookie(w, &http.Cookie{
		Name: name, Value: value, Path: "/", MaxAge: int(age.Seconds()),
		HttpOnly: true, Secure: strings.HasPrefix(s.cfg.Origin, "https://"), SameSite: http.SameSiteStrictMode,
	})
}

// throttle slows down guessing. It counts wrong passwords from everyone
// together, since an address is easy to change.
type throttle struct {
	sync.Mutex
	failures []time.Time
}

func (t *throttle) tooMany(now time.Time) bool {
	t.failures = slices.DeleteFunc(t.failures, func(at time.Time) bool { return now.Sub(at) > time.Minute })
	return len(t.failures) >= 8
}

func (t *throttle) failed(now time.Time) { t.failures = append(t.failures, now) }

func (t *throttle) reset() { t.failures = nil }
