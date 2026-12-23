package bridge

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"folio/internal/vault"
	"github.com/modelcontextprotocol/go-sdk/auth"
)

// The scopes a grant can have. One does not imply another.
const (
	scopeRead    = "read"
	scopeComment = "comment"
	scopeWrite   = "write"
	scopePurge   = "purge"
	scopeGit     = "git"
)

var scopes = []string{scopeRead, scopeComment, scopeWrite, scopePurge, scopeGit}

// grant says what one agent may do. It holds either the hash of the agent's
// token or its subject at the OAuth issuer.
type grant struct {
	TokenSHA256 string   `json:"tokenSha256"`
	Subject     string   `json:"subject"`
	Scopes      []string `json:"scopes"`
	Folder      string   `json:"folder"`
	// Remote also accepts a token grant at the public HTTPS endpoint, for an
	// owner who wants a static bearer token instead of an OAuth issuer.
	Remote bool `json:"remote"`
}

// grants are all grants, by where and how they are checked.
type grants struct {
	local    []grant          // tokens for the private socket
	remote   []grant          // those of them that the public endpoint takes too
	subjects map[string]grant // OAuth subjects, for the public endpoint only
}

var errGrants = errors.New("invalid MCP_GRANTS: expected unique token hashes or subjects, scopes, optional relative folder and optional remote on token grants")

func parseGrants(raw string) (grants, error) {
	var list []grant
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&list) != nil || dec.Decode(new(any)) != io.EOF {
		return grants{}, errGrants
	}
	out := grants{subjects: map[string]grant{}}
	hashes := map[string]bool{}
	for _, g := range list {
		if !g.valid() {
			return grants{}, errGrants
		}
		if g.Subject != "" {
			if _, exists := out.subjects[g.Subject]; exists {
				return grants{}, errGrants
			}
			out.subjects[g.Subject] = g
			continue
		}
		g.TokenSHA256 = strings.ToLower(g.TokenSHA256)
		if hashes[g.TokenSHA256] {
			return grants{}, errGrants
		}
		hashes[g.TokenSHA256] = true
		out.local = append(out.local, g)
		if g.Remote {
			out.remote = append(out.remote, g)
		}
	}
	return out, nil
}

func (g grant) valid() bool {
	if g.Subject != "" {
		if g.TokenSHA256 != "" || g.Remote {
			return false
		}
	} else if !isDigest(strings.ToLower(g.TokenSHA256)) {
		return false
	}
	if len(g.Scopes) == 0 || g.Folder != "" && !vault.ValidPath(g.Folder) {
		return false
	}
	for _, scope := range g.Scopes {
		// Emptying the trash and syncing Git concern the whole vault.
		if !slices.Contains(scopes, scope) || g.Folder != "" && (scope == scopePurge || scope == scopeGit) {
			return false
		}
	}
	return true
}

// info is what a request may do once its token is verified. newAccess reads it.
func (g grant) info(principal string, expires time.Time) *auth.TokenInfo {
	return &auth.TokenInfo{
		UserID: digest(principal), Scopes: g.Scopes, Expiration: expires,
		Extra: map[string]any{"folder": g.Folder},
	}
}

func verifyHash(tokens []grant) auth.TokenVerifier {
	return func(_ context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
		hash := digest(token)
		for _, g := range tokens {
			if subtle.ConstantTimeCompare([]byte(hash), []byte(g.TokenSHA256)) == 1 {
				return g.info("local:"+hash, time.Time{}), nil
			}
		}
		return nil, auth.ErrInvalidToken
	}
}

// inside reports whether a path is in a granted folder, which is the whole
// vault if empty. Never clean an invalid path into or out of a grant.
func inside(folder, p string) bool {
	return (folder == "" || p == folder || strings.HasPrefix(p, folder+"/")) && vault.ValidPath(p)
}

// isDigest reports whether a string could come from digest.
func isDigest(s string) bool {
	hash, err := hex.DecodeString(s)
	return err == nil && len(hash) == sha256.Size && s == strings.ToLower(s)
}

// digest is the lowercase hexadecimal SHA-256.
func digest[T string | []byte](v T) string {
	sum := sha256.Sum256([]byte(v))
	return hex.EncodeToString(sum[:])
}
