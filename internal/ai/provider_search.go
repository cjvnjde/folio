package ai

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/maximhq/bifrost/core/providers/gemini"

	"folio/internal/tools"
)

// Native provider web search: OpenRouter (openrouter:web_search with configurable
// engine/mode), OpenAI (Responses API web_search_preview), Google Gemini (Google Search
// grounding), and Anthropic (web_search_20250305). Isolated strictly to known official
// provider hosts so unknown local proxies are never queried unexpectedly.

const searchPolicy = "Search the web once, for exactly the query of the user, word by word. Then answer only: ok"

var errSearch = errors.New("The search service could not answer.")

const (
	// Default OpenRouter engine/mode: good pages for a fifth of the price of the others.
	defaultOpenRouterEngine = "parallel"
	defaultOpenRouterMode   = "fast"
	// OpenRouter gives no more for one query.
	mostResults = 25
	searchTime  = 40 * time.Second
	// A run can go on without a search, so it doesn't wait for long.
	searchTries = 3
)

// searches tells whether the provider supports native web search.
func (p *openAI) searches() bool {
	return p.router || p.nativeKind != ""
}

// searchWithOptions finds public pages, honoring OpenRouter engine/mode when configured.
func (p *openAI) searchWithOptions(ctx context.Context, model ModelChoice, query string, results int, engine, mode string) ([]tools.WebResult, used, error) {
	switch {
	case p.router || p.nativeKind == "openrouter":
		return p.searchOpenRouter(ctx, model, query, results, engine, mode)
	case p.nativeKind == "openai":
		return p.searchOpenAI(ctx, model, query)
	case p.nativeKind == "gemini":
		return p.searchGemini(ctx, model, query)
	case p.nativeKind == "anthropic":
		return p.searchAnthropic(ctx, model, query)
	default:
		return nil, used{}, errSearch
	}
}

func (p *openAI) searchOpenRouter(ctx context.Context, model ModelChoice, query string, results int, engine, mode string) ([]tools.WebResult, used, error) {
	ctx, stop := context.WithTimeout(ctx, searchTime)
	defer stop()
	engine = cmp.Or(strings.TrimSpace(engine), defaultOpenRouterEngine)
	mode = cmp.Or(strings.TrimSpace(mode), defaultOpenRouterMode)
	type parameters struct {
		Engine  string `json:"engine"`
		Mode    string `json:"mode"`
		Results int    `json:"max_results"`
		Uses    int    `json:"max_uses"`
		Size    string `json:"search_context_size"`
	}
	type searchTool struct {
		Type       string     `json:"type"`
		Parameters parameters `json:"parameters"`
	}
	request := struct {
		Model    string       `json:"model"`
		Effort   string       `json:"reasoning_effort,omitempty"`
		Messages []message    `json:"messages"`
		Tools    []searchTool `json:"tools"`
		Choice   string       `json:"tool_choice,omitempty"`
		Calls    int          `json:"max_tool_calls"`
	}{
		model.Model, model.Effort,
		[]message{{Role: "system", Content: searchPolicy}, {Role: "user", Content: query}},
		[]searchTool{{"openrouter:web_search", parameters{engine, mode, min(results, mostResults), 1, "low"}}},
		"required", 1,
	}
	res, err := p.post(ctx, "/chat/completions", "application/json", request)
	if refused(err, http.StatusBadRequest) || refused(err, http.StatusNotFound) {
		// Not every model can be told to use a tool. Most do it when asked.
		request.Choice = ""
		res, err = p.post(ctx, "/chat/completions", "application/json", request)
	}
	if err != nil {
		return nil, used{}, err
	}
	defer res.Body.Close()
	var answer struct {
		Choices []struct {
			Message struct {
				Annotations []struct {
					Type string `json:"type"`
					Page struct {
						URL     string `json:"url"`
						Title   string `json:"title"`
						Content string `json:"content"`
					} `json:"url_citation"`
				} `json:"annotations"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
			Error        any    `json:"error"`
		} `json:"choices"`
		Usage jsontext.Value `json:"usage"`
		Error any            `json:"error"`
	}
	if json.UnmarshalRead(io.LimitReader(res.Body, 4<<20), &answer) != nil {
		return nil, used{}, errProvider
	}
	found, failed := []tools.WebResult{}, answer.Error != nil
	for _, choice := range answer.Choices {
		failed = failed || choice.Error != nil || choice.FinishReason == "error"
		for _, note := range choice.Message.Annotations {
			r, ok := tools.NewWebResult(oneLine(note.Page.Title), note.Page.URL, strings.Join(strings.Fields(note.Page.Content), " "), "")
			known := slices.ContainsFunc(found, func(other tools.WebResult) bool { return other.URL == r.URL })
			if note.Type == "url_citation" && ok && !known {
				found = append(found, r)
			}
		}
	}
	if failed && len(found) == 0 {
		return nil, used{}, errProvider
	}
	return found, tally(answer.Usage), nil
}

// searchOpenAI uses OpenAI's Responses API with the built-in web_search_preview tool.
func (p *openAI) searchOpenAI(ctx context.Context, model ModelChoice, query string) ([]tools.WebResult, used, error) {
	ctx, stop := context.WithTimeout(ctx, searchTime)
	defer stop()
	type webTool struct {
		Type string `json:"type"`
	}
	request := struct {
		Model        string    `json:"model"`
		Instructions string    `json:"instructions"`
		Input        string    `json:"input"`
		Tools        []webTool `json:"tools"`
	}{
		Model:        model.Model,
		Instructions: searchPolicy,
		Input:        query,
		Tools:        []webTool{{Type: "web_search_preview"}},
	}
	res, err := p.post(ctx, "/responses", "application/json", request)
	if err != nil {
		return nil, used{}, err
	}
	defer res.Body.Close()
	var answer struct {
		Output []struct {
			Content []struct {
				Text        string `json:"text"`
				Annotations []struct {
					Type  string `json:"type"`
					URL   string `json:"url"`
					Title string `json:"title"`
				} `json:"annotations"`
			} `json:"content"`
		} `json:"output"`
		Usage jsontext.Value `json:"usage"`
		Error any            `json:"error"`
	}
	if json.UnmarshalRead(io.LimitReader(res.Body, 4<<20), &answer) != nil || answer.Error != nil {
		return nil, used{}, errProvider
	}
	found := []tools.WebResult{}
	for _, out := range answer.Output {
		for _, part := range out.Content {
			for _, ann := range part.Annotations {
				if ann.Type != "url_citation" {
					continue
				}
				r, ok := tools.NewWebResult(oneLine(ann.Title), ann.URL, "", "")
				if ok && !slices.ContainsFunc(found, func(other tools.WebResult) bool { return other.URL == r.URL }) {
					found = append(found, r)
				}
			}
		}
	}
	return found, tally(answer.Usage), nil
}

// searchGemini uses Google's native Gemini generateContent endpoint with Google Search grounding.
func (p *openAI) searchGemini(ctx context.Context, model ModelChoice, query string) ([]tools.WebResult, used, error) {
	ctx, stop := context.WithTimeout(ctx, searchTime)
	defer stop()
	rawModel := strings.TrimPrefix(model.Model, "models/")
	baseOrigin := originOfURL(p.endpoint)
	if baseOrigin == "" {
		return nil, used{}, errProvider
	}
	endpoint := baseOrigin + "/v1beta/models/" + url.PathEscape(rawModel) + ":generateContent"
	payload := map[string]any{
		"system_instruction": map[string]any{"parts": []map[string]string{{"text": searchPolicy}}},
		"contents":           []map[string]any{{"role": "user", "parts": []map[string]string{{"text": query}}}},
		"tools":              []map[string]any{{"google_search": map[string]any{}}},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, used{}, errProvider
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, used{}, errProvider
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if p.key != "" {
		req.Header.Set("x-goog-api-key", p.key)
	}
	res, err := p.client.Do(req)
	if err != nil {
		return nil, used{}, errProvider
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, used{}, statusError{code: res.StatusCode, wait: retryAfter(res.Header)}
	}
	var answer struct {
		Candidates []struct {
			Grounding struct {
				Chunks []struct {
					Web *struct {
						URI   string `json:"uri"`
						Title string `json:"title"`
					} `json:"web"`
				} `json:"groundingChunks"`
			} `json:"groundingMetadata"`
		} `json:"candidates"`
		Usage *gemini.GenerateContentResponseUsageMetadata `json:"usageMetadata"`
	}
	if json.UnmarshalRead(io.LimitReader(res.Body, 4<<20), &answer) != nil {
		return nil, used{}, errProvider
	}
	found := []tools.WebResult{}
	for _, cand := range answer.Candidates {
		for _, ch := range cand.Grounding.Chunks {
			if ch.Web == nil {
				continue
			}
			r, ok := tools.NewWebResult(oneLine(ch.Web.Title), ch.Web.URI, "", "")
			if ok && !slices.ContainsFunc(found, func(other tools.WebResult) bool { return other.URL == r.URL }) {
				found = append(found, r)
			}
		}
	}
	return found, geminiUsage(answer.Usage), nil
}

// searchAnthropic calls Anthropic's Messages API with the built-in web_search server tool.
func (p *openAI) searchAnthropic(ctx context.Context, model ModelChoice, query string) ([]tools.WebResult, used, error) {
	ctx, stop := context.WithTimeout(ctx, searchTime)
	defer stop()
	baseOrigin := originOfURL(p.endpoint)
	if baseOrigin == "" {
		return nil, used{}, errProvider
	}
	payload := map[string]any{
		"model":      model.Model,
		"max_tokens": 256,
		"system":     searchPolicy,
		"messages":   []map[string]string{{"role": "user", "content": query}},
		"tools":      []map[string]any{{"type": "web_search_20250305", "name": "web_search", "max_uses": 1}},
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, used{}, errProvider
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, baseOrigin+"/v1/messages", bytes.NewReader(raw))
	if err != nil {
		return nil, used{}, errProvider
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("anthropic-version", anthropicAPIVersion)
	if p.key != "" {
		req.Header.Set("x-api-key", p.key)
	}
	res, err := p.client.Do(req)
	if err != nil {
		return nil, used{}, errProvider
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, used{}, statusError{code: res.StatusCode, wait: retryAfter(res.Header)}
	}
	var answer struct {
		Content []struct {
			Type    string         `json:"type"`
			Content jsontext.Value `json:"content"`
		} `json:"content"`
		Usage jsontext.Value `json:"usage"`
	}
	if json.UnmarshalRead(io.LimitReader(res.Body, 4<<20), &answer) != nil {
		return nil, used{}, errProvider
	}
	found := []tools.WebResult{}
	answered, refused := false, ""
	for _, blk := range answer.Content {
		if blk.Type != "web_search_tool_result" {
			continue
		}
		var items []struct {
			Type    string `json:"type"`
			URL     string `json:"url"`
			Title   string `json:"title"`
			PageAge string `json:"page_age"`
		}
		if json.Unmarshal(blk.Content, &items) != nil {
			// A search that failed has an error here, such as a second one after the one that is allowed.
			var failed struct {
				Code string `json:"error_code"`
			}
			if json.Unmarshal(blk.Content, &failed) != nil {
				return nil, used{}, errProvider
			}
			refused = failed.Code
			continue
		}
		answered = true
		for _, item := range items {
			if item.Type != "web_search_result" {
				continue
			}
			r, ok := tools.NewWebResult(oneLine(item.Title), item.URL, "", item.PageAge)
			if ok && !slices.ContainsFunc(found, func(other tools.WebResult) bool { return other.URL == r.URL }) {
				found = append(found, r)
			}
		}
	}
	switch {
	case answered || refused == "":
		return found, tally(answer.Usage), nil
	case refused == "unavailable" || refused == "too_many_requests":
		return nil, used{}, errProvider
	}
	// The same words fail again.
	return nil, used{}, errSearch
}

// search is one search of a run, by the cheap model on a native-search provider.
func (s *Service) search(ctx context.Context, w *work, in tools.WebSearch) ([]tools.WebResult, spending, error) {
	cfg := s.Config()
	preferred := w.cheap.Model
	if preferred == "" {
		preferred = w.Model
	}
	engine, mode, requireOR := s.openRouterSearchOptions()
	_, prov, chosen, ok := s.searchProviderFor(cfg, preferred, requireOR)
	if !ok {
		return nil, spending{}, errSearch
	}
	// OpenRouter caps total results at 25; avoid redundant requests past page 3.
	if oa, isOA := prov.(*openAI); isOA && (oa.router || oa.nativeKind == "openrouter") {
		if (in.Page-1)*tools.ResultsPerPage >= mostResults {
			return []tools.WebResult{}, spending{}, nil
		}
	}
	role := ModelRoleCheap
	if chosen == w.Model && chosen != w.cheap.Model {
		role = ModelRoleDefault
	}
	cost := spending{Role: role, Model: chosen}
	query := oneLine(in.Query)
	if from := in.Start(w.now); !from.IsZero() {
		query += " (published after " + from.Format("2 January 2006") + ")"
	}
	_, raw := splitModel(chosen)
	model := ModelChoice{raw, quickEffort(cfg, chosen, "none", "minimal", "low")}
	type page struct {
		results []tools.WebResult
		used    used
	}
	tries := 0
	out, err := retry(ctx, s.pause, func() (page, error) {
		tries++
		results, u, err := prov.searchWithOptions(ctx, model, query, in.Page*tools.ResultsPerPage, engine, mode)
		if err != nil && tries == searchTries {
			return page{}, errSearch
		}
		return page{results, u}, err
	}, nil, nil)
	cost.Used = out.used
	skip := min((in.Page-1)*tools.ResultsPerPage, len(out.results))
	return out.results[skip:min(skip+tools.ResultsPerPage, len(out.results))], cost, err
}

func (s *Service) searchProviderFor(cfg Config, preferred string, onlyOpenRouter bool) (string, provider, string, bool) {
	if !onlyOpenRouter {
		return s.searchProvider(cfg, preferred)
	}
	providers := s.activeProviders()
	for _, p := range providers {
		oa, ok := p.client.(*openAI)
		if !ok || (!oa.router && oa.nativeKind != "openrouter") {
			continue
		}
		if m := s.searchModelFor(p.info.ID, cfg, preferred); m != "" {
			return p.info.ID, p.client, m, true
		}
	}
	return "", nil, "", false
}
