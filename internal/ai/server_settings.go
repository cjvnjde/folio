package ai

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"

	"folio/internal/mcpclient"
	"folio/internal/secrets"
	"folio/internal/wire"
)

func (s *Service) serverNameTaken(name, exceptID string) bool {
	cfg := s.Config()
	for _, srv := range cfg.AllServers {
		if srv.ID != exceptID && strings.EqualFold(srv.Name, name) {
			return true
		}
	}
	return false
}

func cleanAllow(in []string) ([]string, bool) {
	if len(in) > maxAllowEntries {
		return nil, false
	}
	var out []string
	for _, raw := range in {
		name := strings.TrimSpace(raw)
		if name == "" {
			continue
		}
		if len(name) > maxAllowNameSize || strings.IndexFunc(name, unicode.IsControl) != -1 {
			return nil, false
		}
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out, true
}

func (s *Service) addServer(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	var in MCPServerInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if !mcpclient.ValidName(name) {
		wire.Fail(w, 400, "Use 1–24 letters, digits or hyphens starting with a letter.")
		return
	}
	if s.serverNameTaken(name, "") {
		wire.Fail(w, 409, "An MCP server named "+name+" already exists.")
		return
	}
	cleaned, _, err := secrets.ValidateURL(in.URL, s.localHosts, true)
	if err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	header := strings.TrimSpace(in.Header)
	if header != "" && !mcpclient.ValidHeader(header) {
		wire.Fail(w, 400, "Enter a valid HTTP header name.")
		return
	}
	allow, ok := cleanAllow(in.Allow)
	if !ok {
		wire.Fail(w, 400, "Invalid tool allow list.")
		return
	}
	token := strings.TrimSpace(in.Token)
	if len(token) > 4096 || strings.IndexFunc(token, unicode.IsControl) != -1 {
		wire.Fail(w, 400, "Enter a valid token.")
		return
	}
	if !s.requirePassword(w, in.Password) {
		return
	}

	s.saving.Lock()
	defer s.saving.Unlock()
	if s.serverNameTaken(name, "") {
		wire.Fail(w, 409, "An MCP server named "+name+" already exists.")
		return
	}
	id := randomID("m_")
	var sealed []byte
	if token != "" {
		sealed, err = s.box.Seal(secrets.AAD(secretKindMCP, id, cleaned), []byte(token))
		if err != nil {
			wire.Fail(w, 500, "Could not encrypt the token.")
			return
		}
	}
	allowJSON, _ := json.Marshal(allow)
	_, err = s.db.ExecContext(r.Context(), `INSERT INTO ai_mcp_servers(id,name,url,header,allow,secret,created_at) VALUES (?,?,?,?,?,?,?)`,
		id, name, cleaned, header, allowJSON, sealed, time.Now().UnixMilli())
	if err != nil {
		wire.Fail(w, 500, "Could not save MCP server.")
		return
	}
	if err := s.connectionsSaved(); err != nil {
		wire.Fail(w, 500, "Could not reload MCP servers.")
		return
	}
	wire.Write(w, 200, s.Config())
}

func (s *Service) updateServer(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	id := r.PathValue("id")
	var in MCPServerInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if !mcpclient.ValidName(name) {
		wire.Fail(w, 400, "Use 1–24 letters, digits or hyphens starting with a letter.")
		return
	}
	cleaned, _, err := secrets.ValidateURL(in.URL, s.localHosts, true)
	if err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	header := strings.TrimSpace(in.Header)
	if header != "" && !mcpclient.ValidHeader(header) {
		wire.Fail(w, 400, "Enter a valid HTTP header name.")
		return
	}
	allow, ok := cleanAllow(in.Allow)
	if !ok {
		wire.Fail(w, 400, "Invalid tool allow list.")
		return
	}
	token := strings.TrimSpace(in.Token)
	if len(token) > 4096 || strings.IndexFunc(token, unicode.IsControl) != -1 {
		wire.Fail(w, 400, "Enter a valid token.")
		return
	}

	var curName, curURL, curHeader string
	var curAllowRaw, curSecret []byte
	err = s.db.QueryRowContext(r.Context(), `SELECT name, url, header, allow, secret FROM ai_mcp_servers WHERE id=?`, id).
		Scan(&curName, &curURL, &curHeader, &curAllowRaw, &curSecret)
	if errors.Is(err, sql.ErrNoRows) {
		wire.Fail(w, 404, "MCP server not found.")
		return
	}
	if err != nil {
		wire.Fail(w, 500, "Could not read MCP server.")
		return
	}
	if s.serverNameTaken(name, id) {
		wire.Fail(w, 409, "An MCP server named "+name+" already exists.")
		return
	}
	var curAllow []string
	_ = json.Unmarshal(curAllowRaw, &curAllow)

	urlChanged := cleaned != curURL
	headerChanged := header != curHeader
	allowChanged := !slices.Equal(allow, curAllow)
	if urlChanged || headerChanged || allowChanged {
		if !s.requirePassword(w, in.Password) {
			return
		}
	}

	s.saving.Lock()
	defer s.saving.Unlock()
	var lockedURL, lockedHeader string
	var lockedAllowRaw, lockedSecret []byte
	err = s.db.QueryRowContext(r.Context(), `SELECT url, header, allow, secret FROM ai_mcp_servers WHERE id=?`, id).
		Scan(&lockedURL, &lockedHeader, &lockedAllowRaw, &lockedSecret)
	if errors.Is(err, sql.ErrNoRows) {
		wire.Fail(w, 404, "MCP server not found.")
		return
	}
	if err != nil {
		wire.Fail(w, 500, "Could not read MCP server.")
		return
	}
	if lockedURL != curURL || lockedHeader != curHeader || !bytes.Equal(lockedAllowRaw, curAllowRaw) || !bytes.Equal(lockedSecret, curSecret) {
		wire.Fail(w, 409, "This MCP server changed; try again.")
		return
	}
	if s.serverNameTaken(name, id) {
		wire.Fail(w, 409, "An MCP server named "+name+" already exists.")
		return
	}
	var nextSecret []byte
	switch {
	case token != "":
		nextSecret, err = s.box.Seal(secrets.AAD(secretKindMCP, id, cleaned), []byte(token))
		if err != nil {
			wire.Fail(w, 500, "Could not encrypt the token.")
			return
		}
	case in.ClearToken:
	case urlChanged:
		// Never reuse an existing token on a new address.
		nextSecret = nil
	case len(curSecret) > 0:
		if _, err := s.box.Open(secrets.AAD(secretKindMCP, id, cleaned), curSecret); err != nil {
			wire.Fail(w, 400, "The stored token cannot be read. Enter a new token.")
			return
		}
		nextSecret = curSecret
	}

	allowJSON, _ := json.Marshal(allow)
	_, err = s.db.ExecContext(r.Context(), `UPDATE ai_mcp_servers SET name=?, url=?, header=?, allow=?, secret=? WHERE id=?`,
		name, cleaned, header, allowJSON, nextSecret, id)
	if err != nil {
		wire.Fail(w, 500, "Could not update MCP server.")
		return
	}
	if err := s.connectionsSaved(); err != nil {
		wire.Fail(w, 500, "Could not reload MCP servers.")
		return
	}
	wire.Write(w, 200, s.Config())
}

func (s *Service) deleteServer(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.saving.Lock()
	defer s.saving.Unlock()
	res, err := s.db.ExecContext(r.Context(), `DELETE FROM ai_mcp_servers WHERE id=?`, id)
	if err != nil {
		wire.Fail(w, 500, "Could not remove MCP server.")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		wire.Fail(w, 404, "MCP server not found.")
		return
	}
	if err := s.connectionsSaved(); err != nil {
		wire.Fail(w, 500, "Could not reload MCP servers.")
		return
	}
	wire.Write(w, 200, s.Config())
}

func serverTools(about mcpclient.About) []MCPToolInfo {
	if len(about.Offered) > 0 {
		out := make([]MCPToolInfo, len(about.Offered))
		for i, t := range about.Offered {
			out[i] = MCPToolInfo{
				Name:        t.Name,
				Description: t.Description,
				ReadOnly:    t.ReadOnly,
			}
		}
		return out
	}
	if len(about.Tools) == 0 {
		return nil
	}
	out := make([]MCPToolInfo, len(about.Tools))
	for i, name := range about.Tools {
		out[i] = MCPToolInfo{Name: name}
	}
	return out
}

func (s *Service) testServer(w http.ResponseWriter, r *http.Request) {
	var in MCPServerTestInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	var srv mcpclient.Server
	saved := strings.TrimSpace(in.URL) == ""
	if saved {
		var found *ServerInfo
		cfg := s.Config()
		for i := range cfg.AllServers {
			cand := &cfg.AllServers[i]
			if (in.ID != "" && cand.ID == in.ID) || (in.ID == "" && in.Name != "" && cand.Name == in.Name) {
				found = cand
				break
			}
		}
		if found == nil {
			wire.Fail(w, 404, "MCP server not found.")
			return
		}
		if found.Status != "" && found.Status != ConnectionStatusActive {
			wire.Write(w, 200, ConnectionTestResult{
				OK:    false,
				Error: cmp.Or(found.Issue, "MCP server is turned off."),
			})
			return
		}
		ok := false
		for _, active := range s.activeServers() {
			if active.Name == found.Name {
				srv = active
				ok = true
				break
			}
		}
		if !ok {
			wire.Write(w, 200, ConnectionTestResult{OK: false, Error: "MCP server is turned off."})
			return
		}
	} else {
		if !s.canManage {
			refuse(w, errDisabled)
			return
		}
		cleaned, _, err := secrets.ValidateURL(in.URL, s.localHosts, true)
		if err != nil {
			wire.Fail(w, 400, err.Error())
			return
		}
		header := strings.TrimSpace(in.Header)
		if header != "" && !mcpclient.ValidHeader(header) {
			wire.Fail(w, 400, "Enter a valid HTTP header name.")
			return
		}
		token := strings.TrimSpace(in.Token)
		if len(token) > 4096 || strings.IndexFunc(token, unicode.IsControl) != -1 {
			wire.Fail(w, 400, "Enter a valid token.")
			return
		}
		if in.ID != "" {
			var curURL, curHeader string
			var curSecret []byte
			err = s.db.QueryRowContext(r.Context(), `SELECT url, header, secret FROM ai_mcp_servers WHERE id=?`, in.ID).
				Scan(&curURL, &curHeader, &curSecret)
			if errors.Is(err, sql.ErrNoRows) {
				wire.Fail(w, 404, "MCP server not found.")
				return
			}
			if err != nil {
				wire.Fail(w, 500, "Could not read MCP server.")
				return
			}
			urlChanged := cleaned != curURL
			headerChanged := header != curHeader
			if urlChanged || headerChanged {
				if !s.requirePassword(w, in.Password) {
					return
				}
			}
			if token == "" && !urlChanged && len(curSecret) > 0 {
				plain, err := s.box.Open(secrets.AAD(secretKindMCP, in.ID, curURL), curSecret)
				if err != nil {
					wire.Fail(w, 400, "The stored token cannot be read. Enter a new token.")
					return
				}
				token = string(plain)
			}
		} else {
			if !s.requirePassword(w, in.Password) {
				return
			}
		}
		srv = mcpclient.Server{
			Name:        cmp.Or(strings.TrimSpace(in.Name), "test"),
			URL:         cleaned,
			Token:       token,
			Header:      header,
			DialContext: secrets.SafeDialer(s.localHosts),
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	start := time.Now()
	sess := mcpclient.Open(ctx, []mcpclient.Server{srv})
	defer sess.Close()
	ms := int(time.Since(start).Milliseconds())
	if about, ok := sess.Abouts[srv.Name]; ok {
		if saved {
			s.meet(sess)
		}
		wire.Write(w, 200, ConnectionTestResult{
			OK:        true,
			Count:     len(about.Tools),
			LatencyMS: ms,
			Tools:     serverTools(about),
		})
		return
	}
	wire.Write(w, 200, ConnectionTestResult{
		OK:        false,
		LatencyMS: ms,
		Error:     cmp.Or(sess.Problems[srv.Name], "Could not connect to MCP server."),
	})
}
