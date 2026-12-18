package ai

import (
	"context"
	"database/sql"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
)

// A change of API root must not silently enable models on a different provider.
// Store only a fingerprint of the root, not the URL path or the API key.
const modelSchema = `
CREATE TABLE IF NOT EXISTS ai_model_settings (
 provider BLOB PRIMARY KEY,
 settings BLOB NOT NULL
);`

type modelSettings struct {
	Model         string              `json:"model"`
	DefaultEffort string              `json:"defaultEffort,omitempty"`
	Models        map[string][]string `json:"models"`
	ImageModel    string              `json:"imageModel"`
	ImageModels   []string            `json:"imageModels"`
}

type availableModel struct {
	ID     string   `json:"id"`
	Chat   bool     `json:"chat"`
	Image  bool     `json:"image"`
	Levels []string `json:"levels,omitzero"` // nil: not advertised; []: no reasoning support
}

func (s *Service) loadModels() error {
	var raw []byte
	err := s.db.QueryRow(`SELECT settings FROM ai_model_settings WHERE provider=?`, s.modelKey[:]).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, &s.config.modelSettings)
}

func (s *Service) saveModels(ctx context.Context, choices modelSettings) (config, error) {
	raw, err := json.Marshal(choices)
	if err != nil {
		return config{}, err
	}
	// Serialize the database write and publication, never the provider lookup.
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err = s.db.ExecContext(ctx, `INSERT INTO ai_model_settings(provider,settings) VALUES (?,?)
		ON CONFLICT(provider) DO UPDATE SET settings=excluded.settings`, s.modelKey[:], raw)
	if err != nil {
		return config{}, err
	}
	s.config.modelSettings = choices
	return s.config, nil
}

func (s *Service) models(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		fail(w, 503, "AI is not configured.")
		return
	}
	var choices modelSettings
	if r.Method == http.MethodPut {
		body := http.MaxBytesReader(w, r.Body, 256<<10)
		if json.UnmarshalRead(body, &choices, json.RejectUnknownMembers(true)) != nil || choices.Models == nil || choices.ImageModels == nil {
			fail(w, 400, "Invalid or oversized model settings.")
			return
		}
	}
	ctx, done := s.beginRequest(w, r)
	if done == nil {
		return
	}
	defer done()
	catalog, err := s.provider.listModels(ctx)
	if err != nil {
		fail(w, 502, err.Error())
		return
	}
	if r.Method != http.MethodPut {
		respond(w, 200, map[string]any{"config": s.Config(), "models": catalog})
		return
	}
	if err := choices.validate(catalog); err != nil {
		fail(w, 400, err.Error())
		return
	}
	cfg, err := s.saveModels(ctx, choices)
	if err != nil {
		fail(w, 500, "Could not save model settings.")
		return
	}
	respond(w, 200, cfg)
}

func (c modelSettings) validate(catalog []availableModel) error {
	byID := make(map[string]availableModel, len(catalog))
	for _, m := range catalog {
		byID[m.ID] = m
	}
	for id, levels := range c.Models {
		m := byID[id]
		if !m.Chat {
			return errors.New("Choose available chat models. Reload models if the provider list changed.")
		}
		if levels == nil || !validLevels(levels, m.Levels) {
			return errors.New("Choose distinct thinking levels supported by each enabled chat model.")
		}
	}
	if len(c.Models) == 0 && c.Model != "" || len(c.Models) > 0 && c.Models[c.Model] == nil ||
		c.DefaultEffort != "" && !slices.Contains(c.Models[c.Model], c.DefaultEffort) {
		return errors.New("Choose an enabled default chat model and thinking level.")
	}
	images := make(map[string]bool, len(c.ImageModels))
	for _, id := range c.ImageModels {
		if !byID[id].Image || images[id] {
			return errors.New("Choose distinct available image models. Reload models if the provider list changed.")
		}
		images[id] = true
	}
	if len(images) == 0 && c.ImageModel != "" || len(images) > 0 && !images[c.ImageModel] {
		return errors.New("Choose an enabled default image model.")
	}
	return nil
}

func validName(s string, limit int) bool {
	return s != "" && len(s) <= limit && strings.TrimSpace(s) == s && strings.IndexFunc(s, unicode.IsControl) == -1
}

func validLevels(levels, supported []string) bool {
	if len(levels) > 32 {
		return false
	}
	for i, level := range levels {
		if !validName(level, 64) || slices.Contains(levels[:i], level) || supported != nil && !slices.Contains(supported, level) {
			return false
		}
	}
	return true
}

var errCatalog = errors.New("The AI provider returned an invalid or oversized model list.")

func (p *openAI) listModels(ctx context.Context) ([]availableModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.endpoint+"/models", nil)
	if err != nil {
		return nil, errProvider
	}
	req.Header.Set("Authorization", "Bearer "+p.key)
	req.Header.Set("Accept", "application/json")
	res, err := p.client.Do(req)
	if err != nil {
		return nil, errors.New("Could not load models. Check the provider URL and connection.")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("The model list returned HTTP %d. Check the provider URL and credentials.", res.StatusCode)
	}
	body := &io.LimitedReader{R: res.Body, N: (4 << 20) + 1}
	var out struct {
		Data  []availableModel `json:"data"`
		Error *struct{}        `json:"error"`
	}
	// Enforce the entry cap while decoding, before allocating the entire list.
	seen := make(map[string]bool)
	entries := json.UnmarshalFunc(func(raw []byte, dst *availableModel) error {
		if len(seen) >= 4096 {
			return errCatalog
		}
		m, err := parseModel(raw)
		if err != nil || seen[m.ID] || m.ID == p.key || slices.Contains(m.Levels, p.key) {
			return errCatalog
		}
		seen[m.ID] = true
		*dst = m
		return nil
	})
	if json.UnmarshalRead(body, &out, json.WithUnmarshalers(entries)) != nil || body.N == 0 || out.Error != nil || out.Data == nil {
		return nil, errCatalog
	}
	if len(out.Data) == 0 {
		return nil, errors.New("The AI provider returned no models. Check model access for this key.")
	}
	return out.Data, nil
}

// The OpenAI list format guarantees only an ID. Use explicit capability hints
// when present, never infer support from a model's name or vendor.
func parseModel(raw jsontext.Value) (availableModel, error) {
	var wire struct {
		ID               string         `json:"id"`
		Efforts          []string       `json:"reasoning_efforts"`
		SupportedEfforts []string       `json:"supported_reasoning_efforts"`
		ThinkingLevels   []string       `json:"thinking_levels"`
		Capabilities     jsontext.Value `json:"capabilities"`
	}
	if json.Unmarshal(raw, &wire) != nil || !validName(wire.ID, 512) {
		return availableModel{}, errCatalog
	}
	var caps struct {
		Chat      *bool    `json:"chat"`
		Image     *bool    `json:"image_generation"`
		Reasoning *bool    `json:"reasoning"`
		Efforts   []string `json:"reasoning_efforts"`
	}
	if wire.Capabilities.Kind() == '{' && json.Unmarshal(wire.Capabilities, &caps) != nil {
		return availableModel{}, errCatalog
	}
	m := availableModel{ID: wire.ID, Chat: caps.Chat == nil || *caps.Chat, Image: caps.Image == nil || *caps.Image}
	if caps.Reasoning != nil && !*caps.Reasoning {
		m.Levels = []string{}
	} else {
		for _, levels := range [][]string{wire.Efforts, wire.SupportedEfforts, wire.ThinkingLevels, caps.Efforts} {
			if levels != nil {
				m.Levels = levels
				break
			}
		}
	}
	if !validLevels(m.Levels, nil) {
		return availableModel{}, errCatalog
	}
	return m, nil
}
