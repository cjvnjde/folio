package main

import (
	"cmp"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/bridge"
	"folio/internal/mcpclient"
	"folio/internal/sandbox"
	"folio/internal/secrets"
	"folio/internal/server"
	"folio/internal/tools"
	"folio/internal/vault"
)

// config is what the owner set through the environment. This file is the only
// one that reads it. docs/reference/settings.md has the table of every variable; keep the two in step.
type config struct {
	listen string
	data   string // the vault, its database and its private state
	server server.Config
	ai     ai.Settings
	git    backup.Config
	mcp    bridge.Config
}

// environment looks up a variable, as os.Getenv does.
type environment func(name string) string

func (env environment) or(name, fallback string) string {
	return cmp.Or(env(name), fallback)
}

func (env environment) listen() string { return env.or("LISTEN_ADDR", "127.0.0.1:8080") }

func (env environment) data() string { return env.or("DATA_DIR", "data") }

func (env environment) socket() string {
	return env.or("MCP_SOCKET", filepath.Join(env.data(), "state", "mcp.sock"))
}

// loadConfig reads and checks the settings of the server. It turns down what
// would only fail later, except for the Git remote: notes have to work without
// it, so its mistakes show up as the sync's own error. Malformed AI_BASE_URL,
// AI_API_KEY, AI_MAX_CALLS or AI_MAX_OUTPUT_BYTES only keep AI off, while
// malformed AI_PROVIDERS, LOCAL_HOSTS, MCP_SERVERS or SECRETS_KEY settings
// fail startup.
func loadConfig(env environment) (config, error) {
	cfg := config{
		listen: env.listen(),
		data:   env.data(),
		ai: ai.Settings{
			BaseURL: env("AI_BASE_URL"), Key: env("AI_API_KEY"), KeyFile: env("AI_API_KEY_FILE"),
			Secrets: secrets.Config{
				Key: env("SECRETS_KEY"), KeyFile: env("SECRETS_KEY_FILE"),
				StateDir: filepath.Join(env.data(), "state"),
			},
			MaxCalls: env.budget("AI_MAX_CALLS", 1000, 10_000), MaxOutput: env.budget("AI_MAX_OUTPUT_BYTES", 1<<20, 4<<20),
			Web: tools.WebConfig{
				SearchURL: env("AI_SEARCH_URL"), SearchKey: env("AI_SEARCH_API_KEY"), PapersKey: env("AI_PAPERS_API_KEY"),
			},
			PriceList: env.or("AI_PRICE_LIST", "https://models.dev/api.json"),
		},
		git: backup.Config{
			Mode: backup.Mode(env("GIT_MODE")), URL: env("GIT_URL"), Branch: env("GIT_BRANCH"),
			Username: env("GIT_USERNAME"), Token: env("GIT_TOKEN"), TokenFile: env("GIT_TOKEN_FILE"),
			Pin: env("GIT_PIN"), CAFile: env("GIT_CA_FILE"),
		},
		mcp: bridge.Config{
			Grants: env("MCP_GRANTS"), Socket: env.socket(),
			Issuer: env("MCP_ISSUER"), ClientID: env("MCP_CLIENT_ID"), ClientSecret: env("MCP_CLIENT_SECRET"),
		},
	}
	var err error
	if cfg.server, err = serverConfig(env); err != nil {
		return config{}, err
	}
	if cfg.ai.Providers, err = ai.ParseProviders(env("AI_PROVIDERS")); err != nil {
		return config{}, err
	}
	if cfg.ai.LocalHosts, err = secrets.ParseLocalHosts(env("LOCAL_HOSTS")); err != nil {
		return config{}, err
	}
	if cfg.ai.Servers, err = mcpclient.Parse(env("MCP_SERVERS")); err != nil {
		return config{}, err
	}
	if cfg.ai.Sandbox, err = sandbox.ParseURL(env("AI_SANDBOX_URL")); err != nil {
		return config{}, err
	}
	if cfg.git.Idle, err = env.duration("GIT_IDLE"); err != nil {
		return config{}, err
	}
	if cfg.git.Interval, err = env.duration("GIT_INTERVAL"); err != nil {
		return config{}, err
	}
	if cfg.ai.PriceList == "off" {
		cfg.ai.PriceList = ""
	}
	cfg.mcp.Origin, cfg.mcp.UploadLimit = cfg.server.Origin, cfg.server.UploadLimit
	// Agents get the same tools as the assistant, set up in the same way.
	cfg.ai.Attachments, cfg.mcp.Attachments = cfg.server.Assets, cfg.server.Assets
	cfg.mcp.Web = cfg.ai.Web
	cfg.ai.UploadLimit = cfg.server.UploadLimit
	return cfg, nil
}

func serverConfig(env environment) (server.Config, error) {
	origin, err := appOrigin(env.or("APP_ORIGIN", "http://127.0.0.1:8080"))
	if err != nil {
		return server.Config{}, err
	}
	limit, err := strconv.ParseInt(env.or("UPLOAD_LIMIT_MIB", "64"), 10, 64)
	if err != nil || limit < 1 || limit > 512 {
		return server.Config{}, errors.New("UPLOAD_LIMIT_MIB must be 1–512")
	}
	theme := env.or("THEME", "system")
	if !slices.Contains([]string{"system", "dark", "light"}, theme) {
		return server.Config{}, errors.New("THEME must be system, dark or light")
	}
	vim, err := strconv.ParseBool(env.or("VIM_MODE", "false"))
	if err != nil {
		return server.Config{}, errors.New("VIM_MODE must be true or false")
	}
	assets := strings.TrimSuffix(env("ATTACHMENT_FOLDER"), "/")
	if assets != "" && !vault.ValidPath(assets) {
		return server.Config{}, errors.New("ATTACHMENT_FOLDER must be a vault-relative folder")
	}
	return server.Config{
		Origin: origin, VaultName: env.or("VAULT_NAME", "Folio"), UploadLimit: limit << 20,
		Theme: theme, VimMode: vim, Assets: assets,
		PasswordHash: env("OWNER_PASSWORD_HASH"), PasswordHashFile: env("OWNER_PASSWORD_HASH_FILE"),
	}, nil
}

// appOrigin is the one address the app is used from, written the way a browser
// writes it in the Origin header. The server compares the two as text, so an
// owner's capital letter or default port would lock everyone out.
func appOrigin(raw string) (string, error) {
	invalid := errors.New("APP_ORIGIN must be an HTTPS origin or loopback HTTP origin")
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.TrimSuffix(u.Path, "/") != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", invalid
	}
	host := strings.ToLower(u.Hostname())
	ip, err := netip.ParseAddr(host)
	if err == nil && ip.Is6() {
		host = "[" + ip.String() + "]"
	}
	if strings.ContainsFunc(host, func(r rune) bool { return r > unicode.MaxASCII }) {
		return "", errors.New("APP_ORIGIN must have an international domain name in its xn-- form")
	}
	// Every name below .localhost is this computer too (RFC 6761). Browsers keep
	// the cookies of each apart, which they don't for ports.
	loopback := host == "localhost" || strings.HasSuffix(host, ".localhost") || ip.IsLoopback()
	if u.Scheme != "https" && (u.Scheme != "http" || !loopback) {
		return "", invalid
	}
	origin := u.Scheme + "://" + host
	if port := u.Port(); port != "" && port != defaultPorts[u.Scheme] {
		origin += ":" + port
	}
	return origin, nil
}

var defaultPorts = map[string]string{"http": "80", "https": "443"}

// duration is zero for a variable that is not set.
func (env environment) duration(name string) (time.Duration, error) {
	raw := env(name)
	if raw == "" {
		return 0, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d <= 0 {
		return 0, fmt.Errorf("%s must be a positive duration", name)
	}
	return d, nil
}

// budget is zero, which allows nothing, for a number that is out of range.
func (env environment) budget(name string, fallback, most int) int {
	n, err := strconv.Atoi(env.or(name, strconv.Itoa(fallback)))
	if err != nil || n < 1 || n > most {
		return 0
	}
	return n
}

// clientConfig is for the stdio command, which runs beside an agent and needs
// none of the server's settings.
func clientConfig(env environment) bridge.ClientConfig {
	return bridge.ClientConfig{Socket: env.socket(), Token: env("MCP_TOKEN"), UploadDir: env("MCP_UPLOAD_DIR")}
}
