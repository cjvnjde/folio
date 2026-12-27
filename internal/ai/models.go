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
	catalog, ok := s.available(w, r)
	if !ok {
		return
	}
	for i := range catalog {
		if m := &catalog[i]; m.price != nil {
			m.Price = m.price.shown()
		} else if listed, ok := s.find(r.Context(), m.ID); ok && m.Chat {
			m.Price = listed.Price.shown()
		}
	}
	wire.Write(w, 200, ModelCatalog{Config: s.Config(), Models: catalog})
}

func (s *Service) putModels(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		refuse(w, errDisabled)
		return
	}
	// A page from before an update leaves out what it does not know.
	now := s.Config()
	choices := ModelSettings{VoiceModel: now.VoiceModel, WordsModel: now.WordsModel, Advanced: now.Advanced, Cheap: now.Cheap}
	if !wire.Read(w, r, &choices, 256<<10) {
		return
	}
	if choices.Models == nil || choices.ImageModels == nil {
		wire.Fail(w, 400, "Invalid model settings.")
		return
	}
	// Only accept models that the provider offers now.
	catalog, ok := s.available(w, r)
	if !ok {
		return
	}
	if err := choices.validate(catalog); err != nil {
		wire.Fail(w, 400, err.Error())
		return
	}
	cfg, err := s.saveModels(r.Context(), choices)
	if err != nil {
		wire.Fail(w, 500, "Could not save model settings.")
		return
	}
	wire.Write(w, 200, cfg)
}

// available asks the provider for its models. It answers a request that fails.
func (s *Service) available(w http.ResponseWriter, r *http.Request) ([]AvailableModel, bool) {
	if !s.Config().Configured {
		refuse(w, errDisabled)
		return nil, false
	}
	ctx, done, err := s.begin(r)
	if err != nil {
		refuse(w, err)
		return nil, false
	}
	defer done()
	catalog, err := s.provider.listModels(ctx)
	if err != nil {
		refuseProvider(ctx, w, err)
		return nil, false
	}
	s.keepCatalog(catalog)
	return catalog, true
}

// effort is the thinking level that a chat model works with when a message chooses none.
func (c ModelSettings) effort(model string) string {
	if model == c.Model {
		return c.DefaultEffort
	}
	return c.Efforts[model]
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
	for id, effort := range c.Efforts {
		if !slices.Contains(c.Models[id], effort) {
			return errors.New("Choose an enabled thinking level for each chat model.")
		}
	}
	for _, choice := range []ModelChoice{c.Advanced, c.Cheap} {
		levels, enabled := c.Models[choice.Model]
		if choice.Model != "" && !enabled || choice.Effort != "" && !slices.Contains(levels, choice.Effort) {
			return errors.New("Choose enabled models and thinking levels for hard questions and for helpers.")
		}
	}
	for _, p := range c.Prices {
		if !p.valid() {
			return errors.New("A price is a number of US dollars for a million tokens.")
		}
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
	if c.VoiceModel != "" && !byID[c.VoiceModel].Voice {
		return errors.New("Choose an available voice model. Reload models if the provider list changed.")
	}
	if c.WordsModel != "" && !byID[c.WordsModel].Chat {
		return errors.New("Choose an available model for suggested words. Reload models if the provider list changed.")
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
