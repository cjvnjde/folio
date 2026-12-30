package secrets

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
)

func TestBoxAutoKeyAndMissingRecovery(t *testing.T) {
	dir := t.TempDir()
	box, err := Open(Config{StateDir: dir}, func() (bool, error) { return false, nil })
	if err != nil {
		t.Fatal(err)
	}
	if box.Managed() || box.KeyMissing() {
		t.Fatalf("unexpected flags: managed=%v missing=%v", box.Managed(), box.KeyMissing())
	}
	// Key file is not created until first Seal.
	if _, err := os.Stat(filepath.Join(dir, keyFileName)); !os.IsNotExist(err) {
		t.Fatalf("expected lazy key creation, got err=%v", err)
	}

	aad := AAD("provider", "p_123", "https://openrouter.ai/api/v1")
	ct, err := box.Seal(aad, []byte("sk-secret-1"))
	if err != nil {
		t.Fatal(err)
	}
	// Re-open with existing key file.
	box2, err := Open(Config{StateDir: dir}, func() (bool, error) { return true, nil })
	if err != nil || box2.KeyMissing() {
		t.Fatalf("reopen failed: err=%v missing=%v", err, box2.KeyMissing())
	}
	pt, err := box2.Open(aad, ct)
	if err != nil || !bytes.Equal(pt, []byte("sk-secret-1")) {
		t.Fatalf("open mismatch: pt=%q err=%v", pt, err)
	}
	// Wrong URL in AAD must fail decryption.
	if _, err := box2.Open(AAD("provider", "p_123", "https://evil.example/v1"), ct); err == nil {
		t.Fatal("expected AAD mismatch to fail")
	}

	// Remove secrets.key while encrypted rows exist: Open must NOT silently generate a new key.
	if err := os.Remove(filepath.Join(dir, keyFileName)); err != nil {
		t.Fatal(err)
	}
	box3, err := Open(Config{StateDir: dir}, func() (bool, error) { return true, nil })
	if err != nil {
		t.Fatal(err)
	}
	if !box3.KeyMissing() {
		t.Fatal("expected KeyMissing() when secrets.key is removed with existing encrypted rows")
	}
	if _, err := os.Stat(filepath.Join(dir, keyFileName)); !os.IsNotExist(err) {
		t.Fatal("must not silently regenerate secrets.key on Open")
	}
	if _, err := box3.Open(aad, ct); err == nil {
		t.Fatal("expected decrypt to fail without key")
	}
	// Re-entering a new secret creates a fresh key; old ciphertext still fails to decrypt.
	ctNew, err := box3.Seal(aad, []byte("sk-secret-2"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := box3.Open(aad, ct); err == nil {
		t.Fatal("old ciphertext must still fail under new key")
	}
	if pt2, err := box3.Open(aad, ctNew); err != nil || !bytes.Equal(pt2, []byte("sk-secret-2")) {
		t.Fatalf("new ciphertext open failed: pt=%q err=%v", pt2, err)
	}
}

func TestBoxManagedKeyHexAndBase64(t *testing.T) {
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	hexKey := hex.EncodeToString(raw)
	b64Key := base64.StdEncoding.EncodeToString(raw)

	b1, err := Open(Config{Key: hexKey}, nil)
	if err != nil || !b1.Managed() {
		t.Fatalf("hex open failed: err=%v managed=%v", err, b1.Managed())
	}
	file := filepath.Join(t.TempDir(), "master.key")
	if err := os.WriteFile(file, []byte(b64Key+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	b2, err := Open(Config{Key: "bad", KeyFile: file}, nil)
	if err != nil || !b2.Managed() {
		t.Fatalf("keyFile should win over Key: err=%v", err)
	}
	aad := AAD("mcp", "m_1", "https://mcp.example.org/mcp")
	ct, err := b1.Seal(aad, []byte("tok-abc"))
	if err != nil {
		t.Fatal(err)
	}
	pt, err := b2.Open(aad, ct)
	if err != nil || string(pt) != "tok-abc" {
		t.Fatalf("cross-format open failed: pt=%q err=%v", pt, err)
	}
}

func TestParseLocalHostsAndValidateURL(t *testing.T) {
	hosts, err := ParseLocalHosts("127.0.0.1:8317, Host.Docker.Internal:11434, [::1]:8080")
	if err != nil {
		t.Fatal(err)
	}
	if len(hosts) != 3 {
		t.Fatalf("expected 3 hosts, got %v", hosts)
	}
	if _, err := ParseLocalHosts("127.0.0.1"); err == nil {
		t.Fatal("expected missing port to fail")
	}

	if cleaned, local, err := ValidateURL("https://openrouter.ai/api/v1/", hosts, false); err != nil || local || cleaned != "https://openrouter.ai/api/v1" {
		t.Fatalf("public https failed: cleaned=%q local=%v err=%v", cleaned, local, err)
	}
	if _, local, err := ValidateURL("http://127.0.0.1:8317/v1", hosts, false); err != nil || !local {
		t.Fatalf("allowlisted local failed: local=%v err=%v", local, err)
	}
	if _, _, err := ValidateURL("http://127.0.0.1:6379/v1", hosts, false); err == nil {
		t.Fatal("non-allowlisted local port must fail")
	}
	if _, _, err := ValidateURL("https://169.254.169.254/latest", hosts, false); err == nil {
		t.Fatal("link-local metadata IP must fail")
	}
	if _, _, err := ValidateURL("https://api.example.com/v1?x=1", hosts, false); err == nil {
		t.Fatal("query string should fail when allowQuery=false")
	}
	if _, _, err := ValidateURL("https://mcp.example.com/sse?v=1", hosts, true); err != nil {
		t.Fatalf("query string should pass when allowQuery=true: %v", err)
	}
}

func TestPublicIPBlocksSpecialRanges(t *testing.T) {
	for _, raw := range []string{
		"168.63.129.16",
		"192.88.99.1",
		"2001:10::1",
		"2002:7f00:0001::",
		"3fff::1",
		"127.0.0.1",
		"10.0.0.1",
		"169.254.169.254",
	} {
		if PublicIP(netip.MustParseAddr(raw)) {
			t.Errorf("expected %s to be blocked as non-public", raw)
		}
	}
	for _, raw := range []string{"1.1.1.1", "2606:4700:4700::1111"} {
		if !PublicIP(netip.MustParseAddr(raw)) {
			t.Errorf("expected %s to be allowed as public", raw)
		}
	}
}
