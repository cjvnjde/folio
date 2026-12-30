package ai

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"folio/internal/tools"
)

// OpenRouter searches the web for any of its models. There is no request for a
// search alone, so a small model asks for it and says nothing itself: the pages come
// beside its answer.

const searchPolicy = "Search the web once, for exactly the query of the user, word by word. Then answer only: ok"

var errSearch = errors.New("The search service could not answer.")

const (
	// This engine finds good pages for a fifth of the price of the others.
	searchEngine, searchMode = "parallel", "fast"
	// The service gives no more for one query.
	mostResults = 25
	searchTime  = 40 * time.Second
	// A run can go on without a search, so it doesn't wait for long.
	searchTries = 3
)

// searches tells whether the provider can search the web.
func (p *openAI) searches() bool { return p.router }

// search finds public pages. The model and its thinking level only carry the query.
func (p *openAI) search(ctx context.Context, model ModelChoice, query string, results int) ([]tools.WebResult, used, error) {
	ctx, stop := context.WithTimeout(ctx, searchTime)
	defer stop()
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
		[]searchTool{{"openrouter:web_search", parameters{searchEngine, searchMode, min(results, mostResults), 1, "low"}}},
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
			// The excerpts of tables have many empty lines.
			r, ok := tools.NewWebResult(oneLine(note.Page.Title), note.Page.URL, strings.Join(strings.Fields(note.Page.Content), " "), "")
			known := slices.ContainsFunc(found, func(other tools.WebResult) bool { return other.URL == r.URL })
			if note.Type == "url_citation" && ok && !known {
				found = append(found, r)
			}
		}
	}
	if failed && len(found) == 0 {
		// Not the same as a web that has nothing about it.
		return nil, used{}, errProvider
	}
	return found, tally(answer.Usage), nil
}

// search is one search of a run, by the cheap model if there is one on OpenRouter.
func (s *Service) search(ctx context.Context, w *work, in tools.WebSearch) ([]tools.WebResult, spending, error) {
	cfg := s.Config()
	preferred := w.cheap.Model
	if preferred == "" {
		preferred = w.Model
	}
	_, prov, chosen, ok := s.searchProvider(cfg, preferred)
	if !ok {
		return nil, spending{}, errSearch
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
		results, u, err := prov.search(ctx, model, query, in.Page*tools.ResultsPerPage)
		if err != nil && tries == searchTries {
			return page{}, errSearch
		}
		return page{results, u}, err
	}, nil, nil)
	cost.Used = out.used
	skip := min((in.Page-1)*tools.ResultsPerPage, len(out.results))
	return out.results[skip:min(skip+tools.ResultsPerPage, len(out.results))], cost, err
}
