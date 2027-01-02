package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"

	"folio/internal/tools"

	"github.com/maximhq/bifrost/core/schemas"
)

// ProviderConfig is an AI provider from AI_PROVIDERS.
type ProviderConfig struct {
	Name     string           `json:"name"`
	URL      string           `json:"url"`
	Protocol ProviderProtocol `json:"protocol,omitempty"`
	Key      string           `json:"key"`
	KeyFile  string           `json:"keyFile"`
}

var providerNames = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9-]{0,23}$`)

// ValidProviderName reports whether name is a valid provider identifier.
func ValidProviderName(name string) bool { return providerNames.MatchString(name) }

// ParseProviders reads AI_PROVIDERS. Its errors never repeat what is in it, because
// it can hold API keys.
func ParseProviders(raw string) ([]ProviderConfig, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var list []ProviderConfig
	if json.Unmarshal([]byte(raw), &list, json.RejectUnknownMembers(true)) != nil {
		return nil, errors.New("AI_PROVIDERS must be a JSON list of providers with name, url, and key or keyFile")
	}
	seen := map[string]bool{}
	for i, p := range list {
		key := strings.ToLower(p.Name)
		if !ValidProviderName(p.Name) || seen[key] {
			return nil, fmt.Errorf("AI_PROVIDERS: entry %d needs a name of its own, up to 24 letters, digits and hyphens that start with a letter", i+1)
		}
		seen[key] = true
		u, err := url.Parse(strings.TrimSpace(p.URL))
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
			return nil, fmt.Errorf("AI_PROVIDERS: %s needs an HTTP or HTTPS url without credentials, query or fragment", p.Name)
		}
		if !ValidProviderProtocol(p.Protocol) {
			return nil, fmt.Errorf("AI_PROVIDERS: %s has an unsupported protocol", p.Name)
		}
	}
	return list, nil
}

// A provider accepts data, never executable tools or callbacks into the vault.
type provider interface {
	listModels(context.Context) ([]AvailableModel, error)
	complete(context.Context, completionRequest, func(string)) (completion, error)
	generateImage(ctx context.Context, model, prompt string, source *picture) (picture, error)
	transcribe(ctx context.Context, model string, audio sound) (string, error)
	// searches tells whether it has a web search, and searchWithOptions uses it. Only
	// OpenRouter has an engine and a mode to choose.
	searches() bool
	searchWithOptions(ctx context.Context, model ModelChoice, query string, results int, engine, mode string) ([]tools.WebResult, used, error)
	// embed returns L2-normalized embedding vectors for inputs.
	embed(ctx context.Context, model string, inputs []string, purpose embedPurpose) ([][]float32, error)
}

// decider is implemented by providers that can evaluate closed-set Decisions requests
// (natively on decision endpoints or emulated over chat models via Bifrost).
type decider interface {
	decide(ctx context.Context, req *schemas.BifrostDecisionRequest, emulate bool) (*schemas.BifrostDecisionResponse, used, error)
}

type embedPurpose int

const (
	embedDocument embedPurpose = iota
	embedQuery
)

var (
	errProvider   = errors.New("The AI endpoint could not complete this request. Check the model and connection.")
	errTimeout    = errors.New("The AI endpoint took too long to answer. Try again.")
	errIncomplete = errors.New("The AI response was incomplete. Try a smaller scope.")
	errCut        = errors.New("The connection to the AI endpoint was lost during the answer. Try again.")
	errTooLong    = errors.New("This is more than the model can read at once. Select a smaller passage, start a new chat or choose another model.")
	errBudget     = errors.New("The AI response exceeded the output budget. Try a smaller scope.")
	// The same words are blocked again, and each try costs money.
	errBlocked = errors.New("The AI provider blocked this answer because of its rules. Try other words or another model.")
)
