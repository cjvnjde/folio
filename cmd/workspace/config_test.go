package main

import (
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"folio/internal/ai"
	"folio/internal/backup"
	"folio/internal/bridge"
	"folio/internal/mcpclient"
	"folio/internal/sandbox"
	"folio/internal/secrets"
	"folio/internal/server"
	"folio/internal/tools"
)

// variables is an environment with nothing but these in it.
func variables(set map[string]string) environment {
	return func(name string) string { return set[name] }
}

func TestDefaultConfig(t *testing.T) {
	got, err := loadConfig(variables(nil))
	if err != nil {
		t.Fatal(err)
	}
	want := config{
		listen: "127.0.0.1:8080",
		data:   "data",
		ai:     ai.Settings{Secrets: secrets.Config{StateDir: filepath.Join("data", "state")}, MaxCalls: 1000, MaxOutput: 1 << 20, PriceList: "https://models.dev/api.json", UploadLimit: 64 << 20},
		server: server.Config{Origin: "http://127.0.0.1:8080", VaultName: "Folio", Theme: "system", UploadLimit: 64 << 20},
		mcp:    bridge.Config{Socket: filepath.Join("data", "state", "mcp.sock"), Origin: "http://127.0.0.1:8080", UploadLimit: 64 << 20},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}
}

func TestConfigFromTheEnvironment(t *testing.T) {
	got, err := loadConfig(variables(map[string]string{
		"LISTEN_ADDR": "0.0.0.0:80", "DATA_DIR": "/data",
		"APP_ORIGIN": "https://notes.example", "VAULT_NAME": "Home", "THEME": "dark", "VIM_MODE": "true",
		"ATTACHMENT_FOLDER": "Files/Media/", "UPLOAD_LIMIT_MIB": "512",
		"OWNER_PASSWORD_HASH": "hash", "OWNER_PASSWORD_HASH_FILE": "/run/secrets/owner",
		"GIT_MODE": "two-way", "GIT_URL": "https://git.example/notes.git", "GIT_BRANCH": "main", "GIT_USERNAME": "folio",
		"GIT_TOKEN": "token", "GIT_TOKEN_FILE": "/run/secrets/git", "GIT_PIN": "sha256//pin", "GIT_CA_FILE": "/run/ca.pem",
		"GIT_IDLE": "30s", "GIT_INTERVAL": "1h",
		"AI_BASE_URL": "https://ai.example/v1", "AI_API_KEY": "key", "AI_API_KEY_FILE": "/run/secrets/ai",
		"AI_PROVIDERS": `[{"name":"aistudio","url":"https://generativelanguage.googleapis.com/v1beta/openai","keyFile":"/run/secrets/gemini"}]`,
		"LOCAL_HOSTS":  "127.0.0.1:8317,host.docker.internal:11434",
		"SECRETS_KEY":  "hexkey", "SECRETS_KEY_FILE": "/run/secrets/master",
		"AI_MAX_CALLS": "128", "AI_MAX_OUTPUT_BYTES": "1", "AI_PRICE_LIST": "off",
		"AI_SEARCH_URL": "https://search.example/search", "AI_SEARCH_API_KEY": "search", "AI_PAPERS_API_KEY": "papers",
		"MCP_GRANTS": "[]", "MCP_SOCKET": "/run/mcp.sock", "MCP_ISSUER": "https://login.example",
		"MCP_CLIENT_ID": "folio", "MCP_CLIENT_SECRET": "secret",
		"MCP_SERVERS":    `[{"name":"tracker","url":"https://tracker.example/mcp","tokenFile":"/run/secrets/tracker"}]`,
		"AI_SANDBOX_URL": "unix:///run/sandbox/sandbox.sock",
	}))
	if err != nil {
		t.Fatal(err)
	}
	want := config{
		listen: "0.0.0.0:80",
		data:   "/data",
		server: server.Config{
			Origin: "https://notes.example", VaultName: "Home", Theme: "dark", VimMode: true,
			Assets: "Files/Media", UploadLimit: 512 << 20,
			PasswordHash: "hash", PasswordHashFile: "/run/secrets/owner",
		},
		ai: ai.Settings{
			BaseURL: "https://ai.example/v1", Key: "key", KeyFile: "/run/secrets/ai", MaxCalls: 128, MaxOutput: 1,
			Providers:  []ai.ProviderConfig{{Name: "aistudio", URL: "https://generativelanguage.googleapis.com/v1beta/openai", KeyFile: "/run/secrets/gemini"}},
			LocalHosts: []string{"127.0.0.1:8317", "host.docker.internal:11434"},
			Secrets:    secrets.Config{Key: "hexkey", KeyFile: "/run/secrets/master", StateDir: filepath.Join("/data", "state")},
			Web:        tools.WebConfig{SearchURL: "https://search.example/search", SearchKey: "search", PapersKey: "papers"}, Attachments: "Files/Media", UploadLimit: 512 << 20,
			Servers: []mcpclient.Server{{Name: "tracker", URL: "https://tracker.example/mcp", TokenFile: "/run/secrets/tracker"}},
			Sandbox: sandbox.Config{URL: "unix:///run/sandbox/sandbox.sock"},
		},
		git: backup.Config{
			Mode: backup.ModeTwoWay, URL: "https://git.example/notes.git", Branch: "main", Username: "folio",
			Token: "token", TokenFile: "/run/secrets/git", Pin: "sha256//pin", CAFile: "/run/ca.pem",
			Idle: 30 * time.Second, Interval: time.Hour,
		},
		mcp: bridge.Config{
			Grants: "[]", Socket: "/run/mcp.sock", Issuer: "https://login.example", ClientID: "folio", ClientSecret: "secret",
			Origin: "https://notes.example", UploadLimit: 512 << 20, Attachments: "Files/Media",
			Web: tools.WebConfig{SearchURL: "https://search.example/search", SearchKey: "search", PapersKey: "papers"},
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got  %+v\nwant %+v", got, want)
	}
}

func TestInvalidConfig(t *testing.T) {
	for name, values := range map[string][]string{
		"UPLOAD_LIMIT_MIB":  {"0", "513", "many"},
		"THEME":             {"Dark", "sepia"},
		"VIM_MODE":          {"on"},
		"ATTACHMENT_FOLDER": {"/Files", "../Files", "Files//Media"},
		"GIT_IDLE":          {"30", "-1s", "0s"},
		"GIT_INTERVAL":      {"soon"},
		"MCP_SERVERS":       {"tracker", `[{"name":"tracker"}]`},
		"AI_PROVIDERS":      {"bad", `[{"name":"a","url":"ftp://example.com"}]`, `[{"name":"a","url":"https://a.example/v1"},{"name":"A","url":"https://b.example/v1"}]`},
		"LOCAL_HOSTS":       {"127.0.0.1", "127.0.0.1:99999"},
		"AI_SANDBOX_URL":    {"ftp://127.0.0.1:8090", "unix://relative.sock", "http://127.0.0.1:8090/execute"},
	} {
		for _, value := range values {
			if _, err := loadConfig(variables(map[string]string{name: value})); err == nil {
				t.Errorf("accepted %s=%s", name, value)
			}
		}
	}
	// Notes work without the remote, so its settings never stop the server.
	if _, err := loadConfig(variables(map[string]string{"GIT_MODE": "sideways", "GIT_URL": "nowhere"})); err != nil {
		t.Error("a mistake in the Git remote stopped the server: ", err)
	}
	for _, value := range []string{"0", "10001", "many"} {
		cfg, err := loadConfig(variables(map[string]string{"AI_MAX_CALLS": value}))
		if err != nil || cfg.ai.MaxCalls != 0 {
			t.Errorf("AI_MAX_CALLS=%s: %d calls, %v", value, cfg.ai.MaxCalls, err)
		}
	}
}

func TestAppOrigin(t *testing.T) {
	for raw, want := range map[string]string{
		"https://notes.example":      "https://notes.example",
		"https://notes.example/":     "https://notes.example",
		"https://notes.example:8443": "https://notes.example:8443",
		"http://localhost:8080":      "http://localhost:8080",
		"http://127.0.0.1:8080":      "http://127.0.0.1:8080",
		"http://[::1]:8080":          "http://[::1]:8080",
		"http://notes.localhost:80":  "http://notes.localhost",
		// A browser's Origin header never looks like these.
		"HTTPS://Notes.Example":          "https://notes.example",
		"https://notes.example:443":      "https://notes.example",
		"https://notes.example:":         "https://notes.example",
		"https://notes.example?":         "https://notes.example",
		"http://localhost:80":            "http://localhost",
		"http://LOCALHOST:8080":          "http://localhost:8080",
		"http://[0:0:0:0:0:0:0:1]:80":    "http://[::1]",
		"https://xn--mnchen-3ya.example": "https://xn--mnchen-3ya.example",
		"https://my_notes.example":       "https://my_notes.example",
	} {
		if got, err := appOrigin(raw); err != nil || got != want {
			t.Errorf("%s: got %q %v, want %q", raw, got, err, want)
		}
	}
	for _, raw := range []string{
		"", "notes.example", "https://", "http://notes.example", "http://10.0.0.1:8080", "ftp://notes.example",
		"http://notlocalhost", "http://localhost.example",
		"https://owner@notes.example", "https://notes.example/app", "https://notes.example?a=b", "https://notes.example#top",
		// A browser sends xn--mnchen-3ya.example.
		"https://münchen.example",
	} {
		if got, err := appOrigin(raw); err == nil {
			t.Errorf("accepted %q as %q", raw, got)
		}
	}
}

func TestClientConfig(t *testing.T) {
	got := clientConfig(variables(map[string]string{"DATA_DIR": "/data", "MCP_TOKEN": "secret", "MCP_UPLOAD_DIR": "/uploads"}))
	if want := (bridge.ClientConfig{Socket: "/data/state/mcp.sock", Token: "secret", UploadDir: "/uploads"}); got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}
