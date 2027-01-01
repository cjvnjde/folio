package ai

import (
	"bytes"
	"cmp"
	"context"
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"

	"folio/internal/secrets"
	"folio/internal/wire"
)

func (s *Service) providerNameTaken(name, exceptID string) bool {
	cfg := s.Config()
	for _, p := range cfg.Providers {
		if p.ID != exceptID && strings.EqualFold(p.Name, name) {
			return true
		}
	}
	return false
}

func (s *Service) addProvider(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	var in ProviderInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if !ValidProviderName(name) {
		wire.Fail(w, 400, "Use 1–24 letters, digits or hyphens starting with a letter.")
		return
	}
	if s.providerNameTaken(name, "") {
		wire.Fail(w, 409, "A provider named "+name+" already exists.")
		return
	}
	cleaned, local, err := secrets.ValidateURL(in.URL, s.localHosts, false)
	if err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	if !ValidProviderProtocol(in.Protocol) {
		wire.Fail(w, 400, "Choose a supported provider protocol.")
		return
	}
	key := strings.TrimSpace(in.Key)
	if (!local && key == "") || len(key) > 4096 || strings.IndexFunc(key, unicode.IsControl) != -1 {
		wire.Fail(w, 400, "Enter a valid API key.")
		return
	}
	if !s.requirePassword(w, in.Password) {
		return
	}

	s.saving.Lock()
	defer s.saving.Unlock()
	if s.providerNameTaken(name, "") {
		wire.Fail(w, 409, "A provider named "+name+" already exists.")
		return
	}
	id := randomID("p_")
	sealed := []byte{}
	if key != "" {
		sealed, err = s.box.Seal(secrets.AAD(secretKindAI, id, cleaned), []byte(key))
		if err != nil {
			wire.Fail(w, 500, "Could not encrypt the API key.")
			return
		}
	}
	_, err = s.db.ExecContext(r.Context(), `INSERT INTO ai_providers(id,name,url,protocol,secret,created_at) VALUES (?,?,?,?,?,?)`,
		id, name, cleaned, string(in.Protocol), sealed, time.Now().UnixMilli())
	if err != nil {
		wire.Fail(w, 500, "Could not save provider.")
		return
	}
	if err := s.connectionsSaved(); err != nil {
		wire.Fail(w, 500, "Could not reload providers.")
		return
	}
	s.maybeDefaultVoice(id, cleaned)
	wire.Write(w, 200, s.Config())
}

func (s *Service) updateProvider(w http.ResponseWriter, r *http.Request) {
	if !s.canManage {
		refuse(w, errDisabled)
		return
	}
	id := r.PathValue("id")
	var in ProviderInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	name := strings.TrimSpace(in.Name)
	if !ValidProviderName(name) {
		wire.Fail(w, 400, "Use 1–24 letters, digits or hyphens starting with a letter.")
		return
	}
	cleaned, local, err := secrets.ValidateURL(in.URL, s.localHosts, false)
	if err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	if !ValidProviderProtocol(in.Protocol) {
		wire.Fail(w, 400, "Choose a supported provider protocol.")
		return
	}

	var curName, curURL, curProtocol string
	var curSecret []byte
	err = s.db.QueryRowContext(r.Context(), `SELECT name, url, protocol, secret FROM ai_providers WHERE id=?`, id).Scan(&curName, &curURL, &curProtocol, &curSecret)
	if errors.Is(err, sql.ErrNoRows) {
		wire.Fail(w, 404, "Provider not found.")
		return
	}
	if err != nil {
		wire.Fail(w, 500, "Could not read provider.")
		return
	}
	if s.providerNameTaken(name, id) {
		wire.Fail(w, 409, "A provider named "+name+" already exists.")
		return
	}

	urlChanged := cleaned != curURL
	key := strings.TrimSpace(in.Key)
	if urlChanged {
		if !local && key == "" {
			wire.Fail(w, 400, "Changing the address deletes the stored key. Enter a new API key.")
			return
		}
		if !s.requirePassword(w, in.Password) {
			return
		}
	}
	if key != "" && (len(key) > 4096 || strings.IndexFunc(key, unicode.IsControl) != -1) {
		wire.Fail(w, 400, "Enter a valid API key.")
		return
	}

	s.saving.Lock()
	defer s.saving.Unlock()
	var lockedURL, lockedProtocol string
	var lockedSecret []byte
	err = s.db.QueryRowContext(r.Context(), `SELECT url, protocol, secret FROM ai_providers WHERE id=?`, id).Scan(&lockedURL, &lockedProtocol, &lockedSecret)
	if errors.Is(err, sql.ErrNoRows) {
		wire.Fail(w, 404, "Provider not found.")
		return
	}
	if err != nil {
		wire.Fail(w, 500, "Could not read provider.")
		return
	}
	if lockedURL != curURL || lockedProtocol != curProtocol || !bytes.Equal(lockedSecret, curSecret) {
		wire.Fail(w, 409, "This provider changed; try again.")
		return
	}
	if s.providerNameTaken(name, id) {
		wire.Fail(w, 409, "A provider named "+name+" already exists.")
		return
	}
	nextSecret := curSecret
	if key != "" {
		nextSecret, err = s.box.Seal(secrets.AAD(secretKindAI, id, cleaned), []byte(key))
		if err != nil {
			wire.Fail(w, 500, "Could not encrypt the API key.")
			return
		}
	} else if urlChanged && local {
		nextSecret = []byte{}
	} else if len(curSecret) > 0 {
		// Ensure existing secret still decrypts when keeping it.
		if _, err := s.box.Open(secrets.AAD(secretKindAI, id, cleaned), curSecret); err != nil {
			wire.Fail(w, 400, "The stored key cannot be read. Enter a new API key.")
			return
		}
	} else if !local {
		wire.Fail(w, 400, "The stored key cannot be read. Enter a new API key.")
		return
	}
	_, err = s.db.ExecContext(r.Context(), `UPDATE ai_providers SET name=?, url=?, protocol=?, secret=? WHERE id=?`,
		name, cleaned, string(in.Protocol), nextSecret, id)
	if err != nil {
		wire.Fail(w, 500, "Could not update provider.")
		return
	}
	if err := s.connectionsSaved(); err != nil {
		wire.Fail(w, 500, "Could not reload providers.")
		return
	}
	// "auto" and what it finds are the same protocol, with the same models.
	before, _ := resolveProtocol(ProviderProtocol(curProtocol), curURL)
	if after, _ := resolveProtocol(in.Protocol, cleaned); urlChanged || after != before {
		if err := s.pruneProviderModels(r.Context(), id); err != nil {
			wire.Fail(w, 500, "Could not update saved models.")
			return
		}
	}
	wire.Write(w, 200, s.Config())
}

func (s *Service) deleteProvider(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	s.saving.Lock()
	defer s.saving.Unlock()
	res, err := s.db.ExecContext(r.Context(), `DELETE FROM ai_providers WHERE id=?`, id)
	if err != nil {
		wire.Fail(w, 500, "Could not remove provider.")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		wire.Fail(w, 404, "Provider not found.")
		return
	}
	if err := s.connectionsSaved(); err != nil {
		wire.Fail(w, 500, "Could not reload providers.")
		return
	}
	if err := s.pruneProviderModels(r.Context(), id); err != nil {
		wire.Fail(w, 500, "Could not update saved models.")
		return
	}
	wire.Write(w, 200, s.Config())
}

func (s *Service) testProvider(w http.ResponseWriter, r *http.Request) {
	var in ProviderTestInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	var client provider
	if strings.TrimSpace(in.URL) == "" {
		for _, ap := range s.activeProviders() {
			if ap.info.ID == in.ID {
				client = ap.client
				break
			}
		}
		if client == nil {
			for _, info := range s.Config().Providers {
				if info.ID == in.ID {
					wire.Write(w, 200, ConnectionTestResult{
						OK:    false,
						Error: cmp.Or(info.Issue, "Provider is turned off."),
					})
					return
				}
			}
			wire.Fail(w, 404, "Provider not found.")
			return
		}
	} else {
		if !s.canManage {
			refuse(w, errDisabled)
			return
		}
		cleaned, local, err := secrets.ValidateURL(in.URL, s.localHosts, false)
		if err != nil {
			wire.Fail(w, 400, err.Error())
			return
		}
		if !ValidProviderProtocol(in.Protocol) {
			wire.Fail(w, 400, "Choose a supported provider protocol.")
			return
		}
		key := strings.TrimSpace(in.Key)
		if key != "" && (len(key) > 4096 || strings.IndexFunc(key, unicode.IsControl) != -1) {
			wire.Fail(w, 400, "Enter a valid API key.")
			return
		}
		if in.ID != "" {
			var curURL string
			var curSecret []byte
			err = s.db.QueryRowContext(r.Context(), `SELECT url, secret FROM ai_providers WHERE id=?`, in.ID).Scan(&curURL, &curSecret)
			if errors.Is(err, sql.ErrNoRows) {
				wire.Fail(w, 404, "Provider not found.")
				return
			}
			if err != nil {
				wire.Fail(w, 500, "Could not read provider.")
				return
			}
			if cleaned != curURL {
				if !local && key == "" {
					wire.Fail(w, 400, "Changing the address deletes the stored key. Enter a new API key.")
					return
				}
				if !s.requirePassword(w, in.Password) {
					return
				}
			} else if key == "" && len(curSecret) > 0 {
				plain, err := s.box.Open(secrets.AAD(secretKindAI, in.ID, curURL), curSecret)
				if err != nil || (!local && strings.TrimSpace(string(plain)) == "") {
					wire.Fail(w, 400, "The stored key cannot be read. Enter a new API key.")
					return
				}
				key = string(plain)
			} else if key == "" && !local {
				wire.Fail(w, 400, "The stored key cannot be read. Enter a new API key.")
				return
			}
		} else {
			if !local && key == "" {
				wire.Fail(w, 400, "Enter a valid API key.")
				return
			}
			if !s.requirePassword(w, in.Password) {
				return
			}
		}
		client, _, _ = newProtocolProvider(in.Protocol, cleaned, key, "", s.maxOutput, secrets.SafeDialer(s.localHosts))
		s.attachProviderLogger(client, cmp.Or(hostOfURL(cleaned), "test"))
		if oa, ok := client.(*openAI); ok {
			oa.local = local
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	start := time.Now()
	models, err := client.listModels(ctx)
	ms := int(time.Since(start).Milliseconds())
	if err != nil {
		wire.Write(w, 200, ConnectionTestResult{OK: false, LatencyMS: ms, Error: err.Error()})
		return
	}
	wire.Write(w, 200, ConnectionTestResult{OK: true, Count: len(models), LatencyMS: ms})
}
