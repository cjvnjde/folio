package server

import (
	"os"
	"path/filepath"
	"testing"

	"folio/internal/vault"
)

func TestResetPassword(t *testing.T) {
	a := signedIn(t)
	if err := ResetPassword(a.store.DB(), "a new temporary test phrase"); err != nil {
		t.Fatal(err)
	}
	a.call("GET", "/api/tree", "", 401)
	a.call("POST", "/api/session", encode(t, LoginRequest{Password: testPassword}), 401)
	a.call("POST", "/api/session", encode(t, LoginRequest{Password: "a new temporary test phrase"}), 200)
}

func TestResetPasswordNeedsAnOwner(t *testing.T) {
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	// A first start with an unusable hash leaves the tables without an owner.
	if _, err := newAuth(store.DB(), Config{PasswordHash: "nonsense"}); err == nil {
		t.Fatal("accepted an unusable hash")
	}
	if err := ResetPassword(store.DB(), "a new temporary test phrase"); err == nil {
		t.Fatal("claimed to have changed the password of nobody")
	}
}

func TestOwnerFromAFile(t *testing.T) {
	hash, err := testHash()
	if err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "hash")
	if err := os.WriteFile(file, []byte(hash+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	store, err := vault.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	first, err := newAuth(store.DB(), Config{PasswordHash: "ignored", PasswordHashFile: file})
	if err != nil {
		t.Fatal(err)
	}
	// Later starts keep the owner and don't need the file any more.
	again, err := newAuth(store.DB(), Config{PasswordHashFile: "/missing"})
	if err != nil || again.ownerID != first.ownerID || again.vaultID != first.vaultID {
		t.Fatalf("got %+v %v, want %+v", again, err, first)
	}
	if ok, err := again.checkOwner(testPassword); !ok || err != nil {
		t.Fatal("lost the password: ", err)
	}
}
