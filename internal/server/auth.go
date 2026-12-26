package server

import (
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"strings"
	"time"
)

const sessionLifetime = 30 * 24 * time.Hour

// auth keeps the owner, the browsers they use and their sessions. Of a token
// it stores only the digest, so the database alone lets nobody in.
type auth struct {
	db               *sql.DB
	vaultID, ownerID string
}

func newAuth(db *sql.DB, cfg Config) (*auth, error) {
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS folio_owner (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL, vault TEXT NOT NULL, password TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS folio_sessions (token TEXT PRIMARY KEY, device TEXT NOT NULL, expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS folio_devices (token TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE);`); err != nil {
		return nil, err
	}
	a := &auth{db: db}
	err := db.QueryRow(`SELECT id,vault FROM folio_owner`).Scan(&a.ownerID, &a.vaultID)
	if errors.Is(err, sql.ErrNoRows) {
		err = a.createOwner(cfg)
	}
	return a, err
}

// createOwner makes the vault's one owner on its first start.
func (a *auth) createOwner(cfg Config) error {
	hash := cfg.PasswordHash
	if cfg.PasswordHashFile != "" {
		b, err := os.ReadFile(cfg.PasswordHashFile)
		if err != nil {
			return err
		}
		hash = strings.TrimSpace(string(b))
	}
	if _, err := checkPassword(hash, ""); err != nil {
		return err
	}
	a.ownerID, a.vaultID = random(), random()
	_, err := a.db.Exec(`INSERT INTO folio_owner VALUES(1,?,?,?)`, a.ownerID, a.vaultID, hash)
	return err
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

// checkOwner compares a password with the owner's.
func (a *auth) checkOwner(password string) (bool, error) {
	var hash string
	if err := a.db.QueryRow(`SELECT password FROM folio_owner`).Scan(&hash); err != nil {
		return false, err
	}
	return checkPassword(hash, password)
}

// newSession has the two tokens that go into a browser's cookies. The device's
// outlives the session, so that the browser is known when the owner signs in
// again and its unsent changes still belong to it.
type newSession struct {
	token, deviceToken string
	device             string
}

// startSession gives a browser a new session in place of the one it had. A
// browser without a known device becomes a new one.
func (a *auth) startSession(oldToken, deviceToken string, now time.Time) (newSession, error) {
	tx, err := a.db.Begin()
	if err != nil {
		return newSession{}, err
	}
	defer tx.Rollback()
	// Write before reading: SQLite can't turn a read into a write once another
	// connection has written in between.
	if _, err := tx.Exec(`DELETE FROM folio_sessions WHERE token=? OR expires<=?`, digest(oldToken), now.Unix()); err != nil {
		return newSession{}, err
	}
	out := newSession{token: random(), deviceToken: deviceToken}
	err = tx.QueryRow(`SELECT id FROM folio_devices WHERE token=?`, digest(deviceToken)).Scan(&out.device)
	if errors.Is(err, sql.ErrNoRows) {
		out.deviceToken, out.device = random(), random()
		_, err = tx.Exec(`INSERT INTO folio_devices VALUES(?,?)`, digest(out.deviceToken), out.device)
	}
	if err != nil {
		return newSession{}, err
	}
	if _, err := tx.Exec(`INSERT INTO folio_sessions VALUES(?,?,?)`, digest(out.token), out.device, now.Add(sessionLifetime).Unix()); err != nil {
		return newSession{}, err
	}
	return out, tx.Commit()
}

// device is the browser that sent a request, or empty without a live session.
func (a *auth) device(r *http.Request) (string, error) {
	var device string
	err := a.db.QueryRow(`SELECT device FROM folio_sessions WHERE token=? AND expires>?`, digest(cookie(r, sessionCookie)), time.Now().Unix()).Scan(&device)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return device, err
}

func (a *auth) endSession(token string) error {
	_, err := a.db.Exec(`DELETE FROM folio_sessions WHERE token=?`, digest(token))
	return err
}

func (a *auth) endAllSessions() error {
	_, err := a.db.Exec(`DELETE FROM folio_sessions`)
	return err
}

func random() string { var b [32]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }

func digest(value string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(value))) }
