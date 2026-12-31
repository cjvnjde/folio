package ai

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json/v2"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"folio/internal/mcpclient"
	"folio/internal/secrets"
	"folio/internal/wire"
)

const connectionsSchema = `
CREATE TABLE IF NOT EXISTS ai_providers (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 url TEXT NOT NULL,
 protocol TEXT NOT NULL DEFAULT '',
 secret BLOB NOT NULL,
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_mcp_servers (
 id TEXT PRIMARY KEY,
 name TEXT NOT NULL,
 url TEXT NOT NULL,
 header TEXT NOT NULL DEFAULT '',
 allow BLOB NOT NULL DEFAULT '[]',
 secret BLOB,
 created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_workspace_models (
 singleton INTEGER PRIMARY KEY CHECK (singleton=1),
 settings BLOB NOT NULL,
 endpoints BLOB NOT NULL
);`

const issueKeyMissing = "The server encryption key changed or went missing. Restore the key file or re-enter the API key."

func ensureConnectionsSchema(db *sql.DB) error {
	if _, err := db.Exec(connectionsSchema); err != nil {
		return err
	}
	rows, err := db.Query(`PRAGMA table_info(ai_providers)`)
	if err != nil {
		return err
	}
	hasProtocol := false
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		if name == "protocol" {
			hasProtocol = true
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if !hasProtocol {
		if _, err := db.Exec(`ALTER TABLE ai_providers ADD COLUMN protocol TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	return nil
}

const (
	modelSep         = "::"
	secretKindAI     = "provider"
	secretKindMCP    = "mcp"
	maxAllowEntries  = 128
	maxAllowNameSize = 128
)

type activeProvider struct {
	info         ProviderInfo
	url          string
	client       provider
	endpointHash string
}

// inactiveProvider is one that is turned off, with the reason. Its models stay chosen.
type inactiveProvider struct {
	ProviderProblem
	endpointHash string
}

// PasswordCheck verifies the owner's password under the server's login throttle.
// It returns HTTP 200 on success, or an HTTP error status and message.
type PasswordCheck func(password string) (status int, msg string)

// OnCheckPassword installs the server's owner password verifier for Settings mutations.
func (s *Service) OnCheckPassword(check PasswordCheck) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.checkPassword = check
}

func qualifyModel(providerID, rawID string) string {
	if providerID == "" {
		return rawID
	}
	return providerID + modelSep + rawID
}

func splitModel(ref string) (providerID, rawID string) {
	if p, m, ok := strings.Cut(ref, modelSep); ok && (strings.HasPrefix(p, "env_") || strings.HasPrefix(p, "p_")) {
		return p, m
	}
	return "", ref
}

func endpointHash(rawURL string) string {
	sum := sha256.Sum256([]byte(strings.TrimRight(strings.TrimSpace(rawURL), "/")))
	return hex.EncodeToString(sum[:])
}

func hostOfURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	return u.Host
}

func originOfURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// hostLabel derives a clean provider name from a legacy AI_BASE_URL.
func hostLabel(raw string, taken map[string]bool) string {
	u, err := url.Parse(raw)
	cand := "default"
	if err == nil && u.Hostname() != "" {
		host := strings.ToLower(u.Hostname())
		host = strings.TrimPrefix(host, "api.")
		host = strings.TrimPrefix(host, "www.")
		if first, _, ok := strings.Cut(host, "."); ok && first != "" {
			host = first
		}
		var b strings.Builder
		for _, r := range host {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' {
				b.WriteRune(r)
			}
		}
		if s := b.String(); ValidProviderName(s) {
			cand = s
		}
	}
	if !taken[strings.ToLower(cand)] {
		return cand
	}
	if !taken["default"] {
		return "default"
	}
	return "server"
}

func randomID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}

const missingInEnv = "Provider key or address is missing in the server environment."

// reloadConnections rebuilds the active provider and MCP server registries from
// env configuration plus SQLite Settings rows. Caller must NOT hold s.mu.
func (s *Service) reloadConnections() error {
	var (
		allProviders  []ProviderInfo
		activeMap     = make(map[string]*activeProvider)
		inactive      []inactiveProvider
		envProvNames  = make(map[string]string) // lower -> original
		allServerInfo []ServerInfo
		activeInfo    []ServerInfo
		activeServers []mcpclient.Server
		envSrvNames   = make(map[string]string)
	)

	off := func(info ProviderInfo, url string) {
		allProviders = append(allProviders, info)
		inactive = append(inactive, inactiveProvider{ProviderProblem{ID: info.ID, Name: info.Name, Error: info.Issue}, endpointHash(url)})
	}

	// 1. Env AI_PROVIDERS
	for _, ep := range s.envProviders {
		id := "env_" + strings.ToLower(ep.Name)
		client, endpoint, resolved := newProtocolProvider(ep.Protocol, ep.URL, ep.Key, ep.KeyFile, s.maxOutput, nil)
		keyPresent := readKey(ep.Key, ep.KeyFile) != ""
		active := endpoint != "" && keyPresent && s.canManage
		status := ConnectionStatusActive
		issue := ""
		if !active {
			status = ConnectionStatusKeyMissing
			issue = missingInEnv
		}
		cleanedURL := strings.TrimRight(strings.TrimSpace(ep.URL), "/")
		info := ProviderInfo{
			ID: id, Name: ep.Name, Host: hostOfURL(cleanedURL),
			Protocol: ep.Protocol, ResolvedProtocol: resolved,
			Source: ProviderSourceEnv, HasKey: keyPresent, Status: status, Issue: issue,
		}
		envProvNames[strings.ToLower(ep.Name)] = ep.Name
		if !active {
			off(info, cleanedURL)
			continue
		}
		allProviders = append(allProviders, info)
		activeMap[id] = &activeProvider{info: info, url: cleanedURL, client: client, endpointHash: endpointHash(cleanedURL)}
	}

	// 2. Legacy AI_BASE_URL (id = "")
	takenNames := make(map[string]bool, len(envProvNames))
	for k := range envProvNames {
		takenNames[k] = true
	}
	if s.legacyBase != "" {
		name := hostLabel(s.legacyBase, takenNames)
		resolved, _ := resolveProtocol(ProviderProtocolAuto, s.legacyBase)
		info := ProviderInfo{
			ID: "", Name: name, Host: hostOfURL(s.legacyBase),
			ResolvedProtocol: resolved,
			Source:           ProviderSourceEnv, HasKey: s.legacyReady, Status: ConnectionStatusActive,
		}
		if s.legacyReady && s.canManage {
			envProvNames[strings.ToLower(name)] = name
			allProviders = append([]ProviderInfo{info}, allProviders...)
			activeMap[""] = &activeProvider{info: info, url: s.legacyBase, client: s.provider, endpointHash: endpointHash(s.legacyBase)}
		} else {
			inactive = append(inactive, inactiveProvider{ProviderProblem{ID: "", Name: name, Error: missingInEnv}, endpointHash(s.legacyBase)})
		}
	}

	// 3. Settings AI providers from SQLite
	dialer := secrets.SafeDialer(s.localHosts)
	rows, err := s.db.Query(`SELECT id, name, url, protocol, secret FROM ai_providers ORDER BY created_at, id`)
	if err != nil {
		return err
	}
	type provRow struct {
		id, name, url, protocol string
		secret                  []byte
	}
	var dbProvs []provRow
	for rows.Next() {
		var r provRow
		if err := rows.Scan(&r.id, &r.name, &r.url, &r.protocol, &r.secret); err != nil {
			rows.Close()
			return err
		}
		dbProvs = append(dbProvs, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}

	for _, r := range dbProvs {
		prot := ProviderProtocol(r.protocol)
		resolved, _ := resolveProtocol(prot, r.url)
		info := ProviderInfo{
			ID: r.id, Name: r.name, URL: r.url, Host: hostOfURL(r.url),
			Protocol: prot, ResolvedProtocol: resolved,
			Source: ProviderSourceSettings, HasKey: len(r.secret) > 0, Status: ConnectionStatusActive,
		}
		if envName, dup := envProvNames[strings.ToLower(r.name)]; dup {
			info.Status = ConnectionStatusDuplicate
			info.Issue = "Turned off because the server environment also defines " + envName + ". Rename or remove this entry."
			off(info, r.url)
			continue
		}
		cleaned, local, vErr := secrets.ValidateURL(r.url, s.localHosts, false)
		info.Local = local
		if vErr != nil {
			info.Status = ConnectionStatusBlocked
			info.Issue = vErr.Error()
			off(info, r.url)
			continue
		}
		var keyStr string
		if len(r.secret) > 0 {
			keyBytes, dErr := s.box.Open(secrets.AAD(secretKindAI, r.id, r.url), r.secret)
			if dErr != nil || (!local && strings.TrimSpace(string(keyBytes)) == "") {
				info.Status = ConnectionStatusKeyMissing
				info.Issue = issueKeyMissing
				off(info, r.url)
				continue
			}
			keyStr = strings.TrimSpace(string(keyBytes))
		} else if !local {
			info.Status = ConnectionStatusKeyMissing
			info.Issue = issueKeyMissing
			off(info, r.url)
			continue
		}
		client, endpoint, resolved := newProtocolProvider(prot, cleaned, keyStr, "", s.maxOutput, dialer)
		info.ResolvedProtocol = resolved
		if oa, ok := client.(*openAI); ok {
			oa.local = local
		}
		if !s.canManage || endpoint == "" || (keyStr == "" && !local) {
			info.Status = ConnectionStatusBlocked
			info.Issue = "AI is disabled by server budget limits."
			off(info, r.url)
			continue
		}
		allProviders = append(allProviders, info)
		activeMap[r.id] = &activeProvider{info: info, url: cleaned, client: client, endpointHash: endpointHash(cleaned)}
	}

	// 4. Env MCP_SERVERS
	for _, es := range s.envServers {
		id := "env_" + strings.ToLower(es.Name)
		info := ServerInfo{
			ID: id, Name: es.Name, Host: es.Host(),
			Source: ProviderSourceEnv, Header: es.Header, Allow: slices.Clone(es.Allow),
			HasKey: es.Token != "" || es.TokenFile != "", Status: ConnectionStatusActive,
		}
		envSrvNames[strings.ToLower(es.Name)] = es.Name
		allServerInfo = append(allServerInfo, info)
		activeInfo = append(activeInfo, info)
		activeServers = append(activeServers, es)
	}

	// 5. Settings MCP servers from SQLite
	srows, err := s.db.Query(`SELECT id, name, url, header, allow, secret FROM ai_mcp_servers ORDER BY created_at, id`)
	if err != nil {
		return err
	}
	type srvRow struct {
		id, name, url, header string
		allow, secret         []byte
	}
	var dbSrvs []srvRow
	for srows.Next() {
		var r srvRow
		if err := srows.Scan(&r.id, &r.name, &r.url, &r.header, &r.allow, &r.secret); err != nil {
			srows.Close()
			return err
		}
		dbSrvs = append(dbSrvs, r)
	}
	srows.Close()
	if err := srows.Err(); err != nil {
		return err
	}

	for _, r := range dbSrvs {
		var allow []string
		_ = json.Unmarshal(r.allow, &allow)
		info := ServerInfo{
			ID: r.id, Name: r.name, URL: r.url, Host: hostOfURL(r.url),
			Source: ProviderSourceSettings, Header: r.header, Allow: allow,
			HasKey: len(r.secret) > 0, Status: ConnectionStatusActive,
		}
		if envName, dup := envSrvNames[strings.ToLower(r.name)]; dup {
			info.Status = ConnectionStatusDuplicate
			info.Issue = "Turned off because the server environment also defines " + envName + ". Rename or remove this entry."
			allServerInfo = append(allServerInfo, info)
			continue
		}
		cleaned, local, vErr := secrets.ValidateURL(r.url, s.localHosts, true)
		info.Local = local
		if vErr != nil {
			info.Status = ConnectionStatusBlocked
			info.Issue = vErr.Error()
			allServerInfo = append(allServerInfo, info)
			continue
		}
		token := ""
		if len(r.secret) > 0 {
			tokBytes, dErr := s.box.Open(secrets.AAD(secretKindMCP, r.id, r.url), r.secret)
			if dErr != nil {
				info.Status = ConnectionStatusKeyMissing
				info.Issue = "The server encryption key changed or went missing. Restore the key file or re-enter the token."
				allServerInfo = append(allServerInfo, info)
				continue
			}
			token = string(tokBytes)
		}
		allServerInfo = append(allServerInfo, info)
		activeInfo = append(activeInfo, info)
		activeServers = append(activeServers, mcpclient.Server{
			Name: r.name, URL: cleaned, Token: token, Header: r.header, Allow: allow,
			DialContext: dialer,
		})
	}

	// Endpoint label: single active provider's origin, or legacy endpoint if set.
	endpoint := ""
	if s.legacyBase != "" {
		endpoint = originOfURL(s.legacyBase)
	}
	if endpoint == "" {
		for _, p := range allProviders {
			if p.Status == ConnectionStatusActive {
				if ap, ok := activeMap[p.ID]; ok {
					endpoint = originOfURL(ap.url)
					break
				}
			}
		}
	}

	s.mu.Lock()
	s.providers = activeMap
	s.inactive = inactive
	s.servers = activeServers
	s.config.Providers = allProviders
	s.config.Servers = activeInfo
	s.config.AllServers = allServerInfo
	s.config.Endpoint = endpoint
	s.config.Configured = len(activeMap) > 0 && s.canManage
	s.config.SecretsProtected = s.box.Managed()
	s.config.LocalHosts = slices.Clone(s.localHosts)
	s.config.CanManage = s.canManage
	// Drop cached catalog & MCP abouts so removed/edited integrations refresh.
	s.catalog = nil
	s.listed = time.Time{}
	s.asked = time.Time{}
	s.abouts = nil
	s.greeted = time.Time{}
	s.mu.Unlock()
	s.indexer.notify() // a new key or provider can end what stopped the semantic index
	return nil
}

// activeProviders returns all currently usable providers, resolving legacy "" through s.provider
// so test overrides on s.provider continue to work seamlessly.
func (s *Service) activeProviders() []activeProvider {
	s.mu.Lock()
	defer s.mu.Unlock()
	var list []activeProvider
	for _, info := range s.config.Providers {
		if info.Status != ConnectionStatusActive {
			continue
		}
		p, ok := s.providers[info.ID]
		if !ok {
			continue
		}
		client := p.client
		if info.ID == "" && s.provider != nil {
			client = s.provider
		}
		list = append(list, activeProvider{info: info, url: p.url, client: client, endpointHash: p.endpointHash})
	}
	return list
}

func (s *Service) activeServers() []mcpclient.Server {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.servers)
}

// errProviderOff is for a model that stays chosen while its provider is turned off, or
// was removed meanwhile. Asking again doesn't help.
var errProviderOff = errors.New("The AI provider of this model is turned off or was removed. Check it in Settings, or choose another model.")

func (s *Service) providerFor(modelRef string) (provider, string, error) {
	pid, raw := splitModel(modelRef)
	s.mu.Lock()
	p, ok := s.providers[pid]
	legacy := s.provider
	s.mu.Unlock()
	if !ok {
		return nil, "", errProviderOff
	}
	if pid == "" && legacy != nil {
		return legacy, raw, nil
	}
	return p.client, raw, nil
}

func (s *Service) hasSearch() bool {
	cfg := s.Config()
	if !cfg.Configured {
		return false
	}
	for _, p := range s.activeProviders() {
		if !p.client.searches() {
			continue
		}
		if s.searchModelFor(p.info.ID, cfg, "") != "" || len(cfg.Models) == 0 {
			return true
		}
	}
	return false
}

func (s *Service) searchProvider(cfg Config, preferred string) (string, provider, string, bool) {
	providers := s.activeProviders()
	if preferred != "" {
		pid, _ := splitModel(preferred)
		for _, p := range providers {
			if p.info.ID == pid && p.client.searches() {
				if m := s.searchModelFor(p.info.ID, cfg, preferred); m != "" {
					return p.info.ID, p.client, m, true
				}
			}
		}
	}
	for _, p := range providers {
		if !p.client.searches() {
			continue
		}
		if m := s.searchModelFor(p.info.ID, cfg, preferred); m != "" {
			return p.info.ID, p.client, m, true
		}
	}
	return "", nil, "", false
}

func (s *Service) searchModelFor(pid string, cfg Config, preferred string) string {
	for _, cand := range []string{preferred, cfg.Cheap.Model, cfg.Model} {
		if cand == "" {
			continue
		}
		if cpid, _ := splitModel(cand); cpid == pid {
			return cand
		}
	}
	var matching []string
	for id := range cfg.Models {
		if cpid, _ := splitModel(id); cpid == pid {
			matching = append(matching, id)
		}
	}
	slices.Sort(matching)
	if len(matching) > 0 {
		return matching[0]
	}
	return ""
}

// listAllModels fetches the live model catalog from every active provider in parallel.
// Partial failures are returned in problems while succeeding providers' models are kept.
// So are providers that are turned off, if one of their models is still chosen.
func (s *Service) listAllModels(ctx context.Context) ([]AvailableModel, []ProviderProblem, error) {
	active := s.activeProviders()
	if len(active) == 0 {
		return nil, nil, errDisabled
	}
	type result struct {
		models []AvailableModel
		err    error
		info   ProviderInfo
	}
	results := make([]result, len(active))
	var wg sync.WaitGroup
	for i, p := range active {
		wg.Go(func() {
			list, err := p.client.listModels(ctx)
			results[i] = result{models: list, err: err, info: p.info}
		})
	}
	wg.Wait()

	var (
		all      []AvailableModel
		problems []ProviderProblem
		firstErr error
	)
	for _, res := range results {
		if res.err != nil {
			if firstErr == nil {
				firstErr = res.err
			}
			problems = append(problems, ProviderProblem{ID: res.info.ID, Name: res.info.Name, Error: res.err.Error()})
			continue
		}
		for _, m := range res.models {
			m.ID = qualifyModel(res.info.ID, m.ID)
			if len(active) > 1 || res.info.ID != "" {
				m.ProviderID = res.info.ID
				m.Provider = res.info.Name
			}
			all = append(all, m)
		}
	}
	if len(problems) == len(active) {
		return nil, problems, firstErr
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.inactive {
		if s.config.ModelSettings.use(p.ID) {
			problems = append(problems, p.ProviderProblem)
		}
	}
	return all, problems, nil
}

func (s *Service) requirePassword(w http.ResponseWriter, password string) bool {
	if strings.TrimSpace(password) == "" {
		wire.Fail(w, http.StatusUnauthorized, "Enter your Folio password.")
		return false
	}
	s.mu.Lock()
	check := s.checkPassword
	s.mu.Unlock()
	if check == nil {
		wire.Fail(w, http.StatusServiceUnavailable, "Password check is unavailable.")
		return false
	}
	if status, msg := check(password); status != http.StatusOK {
		if status == http.StatusTooManyRequests {
			w.Header().Set("Retry-After", "60")
		}
		wire.Fail(w, status, msg)
		return false
	}
	return true
}

func (s *Service) providerNameTaken(name, exceptID string) bool {
	cfg := s.Config()
	for _, p := range cfg.Providers {
		if p.ID != exceptID && strings.EqualFold(p.Name, name) {
			return true
		}
	}
	return false
}

func (s *Service) serverNameTaken(name, exceptID string) bool {
	cfg := s.Config()
	for _, srv := range cfg.AllServers {
		if srv.ID != exceptID && strings.EqualFold(srv.Name, name) {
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
	if err := s.reloadConnections(); err != nil {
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
	if err := s.reloadConnections(); err != nil {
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
	if err := s.reloadConnections(); err != nil {
		wire.Fail(w, 500, "Could not reload providers.")
		return
	}
	if err := s.pruneProviderModels(r.Context(), id); err != nil {
		wire.Fail(w, 500, "Could not update saved models.")
		return
	}
	wire.Write(w, 200, s.Config())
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
	if err := s.reloadConnections(); err != nil {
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
	if err := s.reloadConnections(); err != nil {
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
	if err := s.reloadConnections(); err != nil {
		wire.Fail(w, 500, "Could not reload MCP servers.")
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

func (s *Service) testServer(w http.ResponseWriter, r *http.Request) {
	var in MCPServerTestInput
	if !wire.Read(w, r, &in, 32<<10) {
		return
	}
	var srv mcpclient.Server
	if strings.TrimSpace(in.URL) == "" {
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
		wire.Write(w, 200, ConnectionTestResult{OK: true, Count: len(about.Tools), LatencyMS: ms})
		return
	}
	wire.Write(w, 200, ConnectionTestResult{
		OK:        false,
		LatencyMS: ms,
		Error:     cmp.Or(sess.Problems[srv.Name], "Could not connect to MCP server."),
	})
}
