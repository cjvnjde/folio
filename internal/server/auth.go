package server

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/argon2"

	"folio/internal/wire"
)

const sessionLifetime = 30 * 24 * time.Hour
const cookieName = "folio_session"
const deviceName = "folio_device"

func random() string             { var b [32]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func digest(value string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(value))) }

func PasswordHash(password string) (string, error) {
	if len(password) < 12 || len(password) > 1024 {
		return "", errors.New("use a 12–1024 byte passphrase")
	}
	salt := make([]byte, 16)
	rand.Read(salt)
	key := argon2.IDKey([]byte(password), salt, 3, 65536, 2, 32)
	return fmt.Sprintf("$argon2id$v=19$m=65536,t=3,p=2$%s$%s", base64.RawStdEncoding.EncodeToString(salt), base64.RawStdEncoding.EncodeToString(key)), nil
}

func checkPassword(hash, password string) (bool, error) {
	bad := errors.New("invalid owner hash; use workspace hash-password")
	parts := strings.Split(hash, "$")
	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != "v=19" {
		return false, bad
	}
	var m, t uint32
	var p uint8
	if n, err := fmt.Sscanf(parts[3], "m=%d,t=%d,p=%d", &m, &t, &p); err != nil || n != 3 || m < 19456 || m > 262144 || t < 1 || t > 10 || p < 1 || p > 16 {
		return false, bad
	}
	salt, e1 := base64.RawStdEncoding.DecodeString(parts[4])
	key, e2 := base64.RawStdEncoding.DecodeString(parts[5])
	if e1 != nil || e2 != nil || len(salt) < 8 || len(salt) > 128 || len(key) < 16 || len(key) > 64 {
		return false, bad
	}
	return subtle.ConstantTimeCompare(key, argon2.IDKey([]byte(password), salt, t, m, p, uint32(len(key)))) == 1, nil
}

type auth struct {
	db               *sql.DB
	secure           bool
	vaultID, ownerID string
	loginMu          sync.Mutex
	attempts         []time.Time
}

func newAuth(db *sql.DB, cfg Config) (*auth, error) {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS folio_owner (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, vault TEXT NOT NULL, password TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS folio_sessions (token TEXT PRIMARY KEY, device TEXT NOT NULL, expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS folio_devices (token TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE);`)
	if err != nil {
		return nil, err
	}
	a := &auth{db: db, secure: strings.HasPrefix(cfg.Origin, "https://")}
	err = db.QueryRow(`SELECT id,vault FROM folio_owner`).Scan(&a.ownerID, &a.vaultID)
	if errors.Is(err, sql.ErrNoRows) {
		h := cfg.PasswordHash
		if cfg.PasswordHashFile != "" {
			b, err := os.ReadFile(cfg.PasswordHashFile)
			if err != nil {
				return nil, err
			}
			h = strings.TrimSpace(string(b))
		}
		if _, err = checkPassword(h, ""); err != nil {
			return nil, err
		}
		a.ownerID = random()
		a.vaultID = random()
		_, err = db.Exec(`INSERT INTO folio_owner VALUES(1,?,?,?)`, a.ownerID, a.vaultID, h)
	}
	return a, err
}

// ResetPassword replaces the owner's password and signs every device out.
func ResetPassword(db *sql.DB, password string) error {
	h, err := PasswordHash(password)
	if err != nil {
		return err
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	updated, err := tx.Exec(`UPDATE folio_owner SET password=?`, h)
	if err != nil {
		return err
	}
	if n, err := updated.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return errors.New("this data folder has no owner yet: set OWNER_PASSWORD_HASH and start Folio instead")
	}
	if _, err = tx.Exec(`DELETE FROM folio_sessions`); err != nil {
		return err
	}
	return tx.Commit()
}

func cookie(r *http.Request, name string) string {
	c, err := r.Cookie(name)
	if err != nil {
		return ""
	}
	return c.Value
}
func (a *auth) setCookie(w http.ResponseWriter, name, value string, age time.Duration) {
	http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteStrictMode, MaxAge: int(age.Seconds())})
}
func (a *auth) device(r *http.Request) string {
	var device string
	if err := a.db.QueryRow(`SELECT device FROM folio_sessions WHERE token=? AND expires>?`, digest(cookie(r, cookieName)), time.Now().Unix()).Scan(&device); err != nil {
		return ""
	}
	return device
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var in LoginRequest
	if !wire.Read(w, r, &in, 8192) {
		return
	}
	a := s.auth
	a.loginMu.Lock()
	defer a.loginMu.Unlock()
	now := time.Now()
	for len(a.attempts) > 0 && now.Sub(a.attempts[0]) > time.Minute {
		a.attempts = a.attempts[1:]
	}
	if len(a.attempts) >= 8 {
		w.Header().Set("Retry-After", "60")
		wire.Fail(w, http.StatusTooManyRequests, "Too many attempts. Wait a minute.")
		return
	}
	var hash string
	if err := a.db.QueryRow(`SELECT password FROM folio_owner`).Scan(&hash); err != nil {
		wire.Fail(w, http.StatusServiceUnavailable, "Owner unavailable")
		return
	}
	ok, err := checkPassword(hash, in.Password)
	if err != nil || !ok {
		a.attempts = append(a.attempts, now)
		wire.Fail(w, http.StatusUnauthorized, "Incorrect password")
		return
	}
	a.attempts = nil
	deviceToken := cookie(r, deviceName)
	var device string
	err = a.db.QueryRow(`SELECT id FROM folio_devices WHERE token=?`, digest(deviceToken)).Scan(&device)
	if errors.Is(err, sql.ErrNoRows) {
		deviceToken = random()
		device = random()
		_, err = a.db.Exec(`INSERT INTO folio_devices VALUES(?,?)`, digest(deviceToken), device)
	}
	if err != nil {
		wire.Fail(w, http.StatusServiceUnavailable, "Device registration failed")
		return
	}
	token := random()
	if _, err = a.db.Exec(`DELETE FROM folio_sessions WHERE token=? OR expires<=?`, digest(cookie(r, cookieName)), now.Unix()); err == nil {
		_, err = a.db.Exec(`INSERT INTO folio_sessions VALUES(?,?,?)`, digest(token), device, now.Add(sessionLifetime).Unix())
	}
	if err != nil {
		wire.Fail(w, http.StatusServiceUnavailable, "Session unavailable")
		return
	}
	a.setCookie(w, deviceName, deviceToken, 365*24*time.Hour)
	var age time.Duration
	if in.Remember {
		age = sessionLifetime
	}
	a.setCookie(w, cookieName, token, age)
	wire.Write(w, http.StatusOK, s.describe(device))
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
func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	query := `DELETE FROM folio_sessions WHERE token=?`
	if r.URL.Query().Get("all") == "1" {
		query = `DELETE FROM folio_sessions WHERE token=? OR 1=1`
	}
	if _, err := s.auth.db.Exec(query, digest(cookie(r, cookieName))); err != nil {
		wire.Fail(w, http.StatusServiceUnavailable, "Could not revoke session")
		return
	}
	s.auth.setCookie(w, cookieName, "", -time.Second)
	wire.Write(w, http.StatusOK, wire.Ack{OK: true})
}
