// Package secrets encrypts credentials stored in Folio's private SQLite state
// and checks outbound addresses configured from the browser against an explicit
// allowlist of local hosts.
package secrets

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	keySize     = 32
	sealVersion = 1
	keyFileName = "secrets.key"
)

var (
	// ErrKeyMissing reports that encrypted secrets exist but the key is missing or wrong.
	ErrKeyMissing = errors.New("encryption key is missing or does not match")
	// ErrInvalidKey reports that a configured SECRETS_KEY or SECRETS_KEY_FILE is malformed.
	ErrInvalidKey = errors.New("SECRETS_KEY must be 32 bytes encoded as hex or base64")
)

// Config configures where the encryption key comes from.
type Config struct {
	Key      string // SECRETS_KEY
	KeyFile  string // SECRETS_KEY_FILE (wins over Key)
	StateDir string // directory for automatic secrets.key when neither Key nor KeyFile is set
}

// Box encrypts and decrypts secrets with AES-256-GCM bound to AAD.
type Box struct {
	mu       sync.Mutex
	key      []byte
	managed  bool   // true when SECRETS_KEY or SECRETS_KEY_FILE is configured
	autoPath string // path to state/secrets.key when !managed
}

// Open initializes a Box. When neither Key nor KeyFile is set, Open reads
// state/secrets.key if present and never silently generates a new key on startup
// (Seal creates one lazily so missing keys surface as ErrKeyMissing on Open).
func Open(cfg Config) (*Box, error) {
	if cfg.KeyFile != "" {
		raw, err := os.ReadFile(cfg.KeyFile)
		if err != nil {
			return nil, errors.New("SECRETS_KEY_FILE could not be read")
		}
		key, err := decodeKey(string(raw))
		if err != nil {
			return nil, ErrInvalidKey
		}
		return &Box{key: key, managed: true}, nil
	}
	if strings.TrimSpace(cfg.Key) != "" {
		key, err := decodeKey(cfg.Key)
		if err != nil {
			return nil, ErrInvalidKey
		}
		return &Box{key: key, managed: true}, nil
	}
	b := &Box{}
	if cfg.StateDir != "" {
		b.autoPath = filepath.Join(cfg.StateDir, keyFileName)
		raw, err := os.ReadFile(b.autoPath)
		if err == nil {
			key, err := decodeKey(string(raw))
			if err != nil {
				return b, nil
			}
			b.key = key
			return b, nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
	}
	return b, nil
}

// Managed reports whether an external SECRETS_KEY / SECRETS_KEY_FILE is in use.
func (b *Box) Managed() bool {
	if b == nil {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.managed
}

// AAD binds a secret to its kind, immutable ID and endpoint address, never its mutable display name.
func AAD(kind, id, endpoint string) []byte {
	return []byte(kind + "\x00" + id + "\x00" + endpoint)
}

// Seal encrypts plaintext with AES-256-GCM bound to aad. If using an automatic key
// and there is none, Seal creates state/secrets.key (0600) atomically.
func (b *Box) Seal(aad, plaintext []byte) ([]byte, error) {
	if b == nil {
		return nil, ErrKeyMissing
	}
	b.mu.Lock()
	key, err := b.ensureKeyLocked()
	b.mu.Unlock()
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	out := make([]byte, 1+gcm.NonceSize(), 1+gcm.NonceSize()+len(plaintext)+gcm.Overhead())
	out[0] = sealVersion
	if _, err := io.ReadFull(rand.Reader, out[1:1+gcm.NonceSize()]); err != nil {
		return nil, err
	}
	return gcm.Seal(out, out[1:1+gcm.NonceSize()], plaintext, aad), nil
}

// Open decrypts ciphertext produced by Seal using the exact same aad.
func (b *Box) Open(aad, ciphertext []byte) ([]byte, error) {
	if b == nil {
		return nil, ErrKeyMissing
	}
	b.mu.Lock()
	key := b.key
	b.mu.Unlock()
	if len(key) != keySize {
		return nil, ErrKeyMissing
	}
	if len(ciphertext) < 1 || ciphertext[0] != sealVersion {
		return nil, ErrKeyMissing
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	ns := gcm.NonceSize()
	if len(ciphertext) < 1+ns+gcm.Overhead() {
		return nil, ErrKeyMissing
	}
	plain, err := gcm.Open(nil, ciphertext[1:1+ns], ciphertext[1+ns:], aad)
	if err != nil {
		return nil, ErrKeyMissing
	}
	return plain, nil
}

func (b *Box) ensureKeyLocked() ([]byte, error) {
	if len(b.key) == keySize {
		return b.key, nil
	}
	if b.managed {
		return nil, ErrKeyMissing
	}
	if b.autoPath != "" {
		key, err := existingKey(b.autoPath)
		if err != nil {
			return nil, err
		}
		if key != nil {
			b.key = key
			return b.key, nil
		}
	}
	key := make([]byte, keySize)
	if _, err := io.ReadFull(rand.Reader, key); err != nil {
		return nil, err
	}
	if b.autoPath != "" {
		dir := filepath.Dir(b.autoPath)
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		encoded := []byte(hex.EncodeToString(key) + "\n")
		tmp := b.autoPath + ".tmp"
		if err := writeSyncedFile(tmp, encoded); err != nil {
			_ = os.Remove(tmp)
			return nil, err
		}
		if err := os.Rename(tmp, b.autoPath); err != nil {
			_ = os.Remove(tmp)
			return nil, err
		}
		if err := syncDir(dir); err != nil {
			return nil, err
		}
	}
	b.key = key
	return b.key, nil
}

// existingKey looks for a key file before a new one takes its place. The owner may have
// brought it back since the start. One that can't be read gets another name, because
// other secrets can still need it once it is repaired.
func existingKey(name string) ([]byte, error) {
	raw, err := os.ReadFile(name)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if key, err := decodeKey(string(raw)); err == nil {
		return key, nil
	}
	return nil, os.Rename(name, name+".damaged-"+time.Now().UTC().Format("20060102-150405"))
}

func writeSyncedFile(name string, data []byte) error {
	f, err := os.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

func syncDir(dir string) error {
	f, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer f.Close()
	err = f.Sync()
	if errors.Is(err, syscall.EINVAL) || errors.Is(err, syscall.ENOTSUP) || errors.Is(err, syscall.EBADF) {
		return nil
	}
	return err
}

func decodeKey(raw string) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, ErrInvalidKey
	}
	if len(s) == keySize*2 {
		if b, err := hex.DecodeString(s); err == nil && len(b) == keySize {
			return b, nil
		}
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if b, err := enc.DecodeString(s); err == nil && len(b) == keySize {
			return b, nil
		}
	}
	return nil, ErrInvalidKey
}
