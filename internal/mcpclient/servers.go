// Package mcpclient lets Folio's assistant use the tools of other MCP servers,
// which the owner sets up with MCP_SERVERS or in Settings.
//
// It is the other direction of internal/bridge, where agents use the tools of
// Folio. Nothing here reads or changes the vault. A session belongs to one message,
// or only asks what the servers offer.
package mcpclient

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
)

// Server is an entry of MCP_SERVERS or a server added in Settings.
type Server struct {
	// Name is what the owner writes after "@".
	Name string `json:"name"`
	URL  string `json:"url"`
	// Token signs Folio in. The content of TokenFile wins over it.
	Token     string `json:"token"`
	TokenFile string `json:"tokenFile"`
	// Header takes the token as it is, for a server that doesn't read
	// "Authorization: Bearer".
	Header string `json:"header"`
	// Allow names the tools that may run without asking the owner, if they want to
	// be asked at all.
	Allow []string `json:"allow"`
	// DialContext restricts outbound connections for browser-configured servers.
	DialContext func(ctx context.Context, network, addr string) (net.Conn, error) `json:"-"`
}

var (
	// "@quote:1" and "@image:1" are what a message points at. Before, it was "@selection:1".
	reserved = []string{"quote", "image", "selection"}
	names    = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]{0,23}$`)
	headers  = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
)

// ValidName reports whether name can be used after "@" for an MCP server.
func ValidName(name string) bool {
	return names.MatchString(name) && !slices.Contains(reserved, strings.ToLower(name))
}

// ValidHeader reports whether header is an allowed HTTP header name.
func ValidHeader(header string) bool {
	return headers.MatchString(header)
}

// Parse reads the setting. Its errors never repeat what is in it, because it can
// hold tokens.
func Parse(raw string) ([]Server, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var list []Server
	if json.Unmarshal([]byte(raw), &list, json.RejectUnknownMembers(true)) != nil {
		return nil, errors.New("MCP_SERVERS must be a JSON list of servers with name and url, and optional token, tokenFile, header and allow")
	}
	seen := map[string]bool{}
	for i, s := range list {
		key := strings.ToLower(s.Name)
		if !ValidName(s.Name) || seen[key] {
			return nil, fmt.Errorf("MCP_SERVERS: entry %d needs a name of its own, up to 24 letters, digits and hyphens that start with a letter", i+1)
		}
		seen[key] = true
		if !address(s.URL) {
			return nil, fmt.Errorf("MCP_SERVERS: %s needs an HTTPS url without credentials, or HTTP on this machine", s.Name)
		}
		if s.Header != "" && !ValidHeader(s.Header) {
			return nil, fmt.Errorf("MCP_SERVERS: %s has an invalid header", s.Name)
		}
	}
	return list, nil
}

// address tells whether tokens and notes can be sent there unread by others.
func address(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
		return false
	}
	ip, err := netip.ParseAddr(u.Hostname())
	return u.Scheme == "https" || u.Scheme == "http" && (u.Hostname() == "localhost" || err == nil && ip.IsLoopback())
}

// Host is where the server is, for the owner to see.
func (s Server) Host() string {
	u, err := url.Parse(s.URL)
	if err != nil {
		return ""
	}
	return u.Host
}

// signIn is the header that signs Folio in, or nothing. It reads the file each
// time, so that a new token needs no restart.
func (s Server) signIn() (name, value string, err error) {
	token := s.Token
	if s.TokenFile != "" {
		data, err := os.ReadFile(s.TokenFile)
		if err != nil {
			return "", "", errors.New("its token file can't be read")
		}
		token = string(data)
	}
	switch token = strings.TrimSpace(token); {
	case token == "":
		return "", "", nil
	case s.Header == "":
		return "Authorization", "Bearer " + strings.TrimPrefix(token, "Bearer "), nil
	}
	return http.CanonicalHeaderKey(s.Header), token, nil
}
