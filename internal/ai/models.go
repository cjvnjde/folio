package ai

import (
	"context"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode"

	"folio/internal/wire"
)

// A change of API root must not silently enable models on a different provider.
// Store only a fingerprint of the root, not the URL path or the API key.
const modelSchema = `
CREATE TABLE IF NOT EXISTS ai_model_settings (
 provider BLOB PRIMARY KEY,
 settings BLOB NOT NULL
);`

func (s *Service) loadModels() error {
	var raw []byte
	err := s.db.QueryRow(`SELECT settings FROM ai_model_settings WHERE provider=?`, s.modelKey[:]).Scan(&raw)
	if err == sql.ErrNoRows {
		return nil
	}
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, &s.config.ModelSettings)
}

func (s *Service) saveModels(ctx context.Context, choices ModelSettings) (Config, error) {
	raw, err := json.Marshal(choices)
	if err != nil {
		return Config{}, err
	}
	s.saving.Lock()
	defer s.saving.Unlock()
	_, err = s.db.ExecContext(ctx, `INSERT INTO ai_model_settings(provider,settings) VALUES (?,?)
		ON CONFLICT(provider) DO UPDATE SET settings=excluded.settings`, s.modelKey[:], raw)
	if err != nil {
		return Config{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.config.ModelSettings = choices
	return s.config, nil
}

func (s *Service) models(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		wire.Fail(w, 503, "AI is not configured.")
		return
	}
	var choices ModelSettings
	if r.Method == http.MethodPut {
		body := http.MaxBytesReader(w, r.Body, 256<<10)
		if json.UnmarshalRead(body, &choices, json.RejectUnknownMembers(true)) != nil || choices.Models == nil || choices.ImageModels == nil {
			wire.Fail(w, 400, "Invalid or oversized model settings.")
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
		failRequest(ctx, w, err)
		return
	}
	if r.Method != http.MethodPut {
		wire.Write(w, 200, ModelCatalog{Config: s.Config(), Models: catalog})
		return
	}
	if err := choices.validate(catalog); err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	cfg, err := s.saveModels(ctx, choices)
	if err != nil {
		wire.Fail(w, 500, "Could not save model settings.")
		return
	}
	wire.Write(w, 200, cfg)
}

func (c ModelSettings) validate(catalog []AvailableModel) error {
	byID := make(map[string]AvailableModel, len(catalog))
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
