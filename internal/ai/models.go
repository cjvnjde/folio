package ai

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json/v2"
	"errors"
	"maps"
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
	var raw, epRaw []byte
	err := s.db.QueryRow(`SELECT settings, endpoints FROM ai_workspace_models WHERE singleton=1`).Scan(&raw, &epRaw)
	if err == nil {
		var choices ModelSettings
		if err := json.Unmarshal(raw, &choices); err != nil {
			return err
		}
		var endpoints map[string]string
		_ = json.Unmarshal(epRaw, &endpoints)
		choices = s.filterByEndpoints(choices, endpoints)
		choices = s.normalizeGeminiModelIDs(choices)
		s.mu.Lock()
		s.config.ModelSettings = choices
		s.mu.Unlock()
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	// Legacy single-provider row migration / compatibility.
	if s.legacyBase != "" {
		err = s.db.QueryRow(`SELECT settings FROM ai_model_settings WHERE provider=?`, s.modelKey[:]).Scan(&raw)
		if errors.Is(err, sql.ErrNoRows) && s.legacyNormalized != "" && s.legacyNormalized != s.legacyBase {
			normKey := sha256.Sum256([]byte(s.legacyNormalized))
			err = s.db.QueryRow(`SELECT settings FROM ai_model_settings WHERE provider=?`, normKey[:]).Scan(&raw)
		}
		if err == nil {
			var choices ModelSettings
			if err := json.Unmarshal(raw, &choices); err != nil {
				return err
			}
			choices = s.normalizeGeminiModelIDs(choices)
			s.mu.Lock()
			s.config.ModelSettings = choices
			s.mu.Unlock()
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	// Default voice model when OpenRouter is configured and nothing was saved yet.
	for _, p := range s.activeProviders() {
		if def := voiceModels[originOfURL(p.url)]; def != "" {
			s.mu.Lock()
			s.config.VoiceModel = qualifyModel(p.info.ID, def)
			s.mu.Unlock()
			break
		}
	}
	return nil
}

// filterByEndpoints drops models belonging to providers that no longer exist or whose
// endpoint URL fingerprint changed since the models were saved.
func (s *Service) filterByEndpoints(choices ModelSettings, savedEndpoints map[string]string) ModelSettings {
	known := s.currentEndpoints()
	legacyNormHash := ""
	if s.legacyNormalized != "" && s.legacyNormalized != s.legacyBase {
		legacyNormHash = endpointHash(s.legacyNormalized)
	}
	keep := func(ref string) bool {
		if ref == "" {
			return false
		}
		pid, _ := splitModel(ref)
		curHash, exists := known[pid]
		if !exists {
			return false
		}
		if prevHash, ok := savedEndpoints[pid]; ok && prevHash != curHash {
			if !(pid == "" && legacyNormHash != "" && prevHash == legacyNormHash) {
				return false
			}
		}
		return true
	}
	return pruneModels(choices, keep)
}

// normalizeGeminiModelIDs strips legacy "models/" prefixes from saved Gemini model IDs
// (carried over from Gemini's OpenAI-compatible /v1beta/openai model list) so they match
// the native Gemini catalog and remain editable in Settings.
func (s *Service) normalizeGeminiModelIDs(c ModelSettings) ModelSettings {
	s.mu.Lock()
	geminiProvs := make(map[string]bool)
	for _, p := range s.config.Providers {
		if p.ResolvedProtocol == ProviderProtocolGemini {
			geminiProvs[p.ID] = true
		}
	}
	s.mu.Unlock()
	if len(geminiProvs) == 0 {
		return c
	}
	norm := func(ref string) string {
		if ref == "" {
			return ""
		}
		pid, raw := splitModel(ref)
		if !geminiProvs[pid] {
			return ref
		}
		if trimmed, ok := strings.CutPrefix(raw, "models/"); ok && trimmed != "" {
			return qualifyModel(pid, trimmed)
		}
		return ref
	}
	if c.Models != nil {
		next := make(map[string][]string, len(c.Models))
		for id, levels := range c.Models {
			nid := norm(id)
			if _, exists := next[nid]; !exists || nid == id {
				next[nid] = levels
			}
		}
		c.Models = next
	}
	c.Model = norm(c.Model)
	if c.Efforts != nil {
		next := make(map[string]string, len(c.Efforts))
		for id, e := range c.Efforts {
			nid := norm(id)
			if _, exists := next[nid]; !exists || nid == id {
				next[nid] = e
			}
		}
		c.Efforts = next
	}
	if c.Prices != nil {
		next := make(map[string]ModelPrice, len(c.Prices))
		for id, p := range c.Prices {
			nid := norm(id)
			if _, exists := next[nid]; !exists || nid == id {
				next[nid] = p
			}
		}
		c.Prices = next
	}
	c.Advanced.Model = norm(c.Advanced.Model)
	c.Cheap.Model = norm(c.Cheap.Model)
	if c.ImageModels != nil {
		var imgs []string
		for _, id := range c.ImageModels {
			nid := norm(id)
			if !slices.Contains(imgs, nid) {
				imgs = append(imgs, nid)
			}
		}
		c.ImageModels = imgs
	}
	c.ImageModel = norm(c.ImageModel)
	c.VoiceModel = norm(c.VoiceModel)
	c.WordsModel = norm(c.WordsModel)
	c.DecisionModel = norm(c.DecisionModel)
	return c
}

func pruneModels(c ModelSettings, keep func(string) bool) ModelSettings {
	if c.Models != nil {
		next := make(map[string][]string, len(c.Models))
		for id, levels := range c.Models {
			if keep(id) {
				next[id] = levels
			}
		}
		c.Models = next
	}
	if !keep(c.Model) {
		c.Model = ""
		c.DefaultEffort = ""
		var ids []string
		for id := range c.Models {
			ids = append(ids, id)
		}
		slices.Sort(ids)
		if len(ids) > 0 {
			c.Model = ids[0]
			c.DefaultEffort = c.Efforts[c.Model]
		}
	}
	if c.Efforts != nil {
		next := make(map[string]string, len(c.Efforts))
		for id, e := range c.Efforts {
			if keep(id) && c.Models[id] != nil && id != c.Model {
				next[id] = e
			}
		}
		c.Efforts = next
	}
	if c.Prices != nil {
		next := make(map[string]ModelPrice, len(c.Prices))
		for id, p := range c.Prices {
			if keep(id) && c.Models[id] != nil {
				next[id] = p
			}
		}
		c.Prices = next
	}
	if !keep(c.Advanced.Model) || c.Models[c.Advanced.Model] == nil {
		c.Advanced = ModelChoice{}
	}
	if !keep(c.Cheap.Model) || c.Models[c.Cheap.Model] == nil {
		c.Cheap = ModelChoice{}
	}
	if c.ImageModels != nil {
		var imgs []string
		for _, id := range c.ImageModels {
			if keep(id) {
				imgs = append(imgs, id)
			}
		}
		c.ImageModels = imgs
	}
	if !keep(c.ImageModel) || !slices.Contains(c.ImageModels, c.ImageModel) {
		c.ImageModel = ""
		if len(c.ImageModels) > 0 {
			sorted := slices.Clone(c.ImageModels)
			slices.Sort(sorted)
			c.ImageModel = sorted[0]
		}
	}
	if !keep(c.VoiceModel) {
		c.VoiceModel = ""
	}
	if !keep(c.WordsModel) {
		c.WordsModel = ""
	}
	if !keep(c.DecisionModel) {
		c.DecisionModel = ""
	}
	return c
}

// pruneProviderModels removes all saved models belonging to providerID and persists the change.
// Caller must hold s.saving.
func (s *Service) pruneProviderModels(ctx context.Context, providerID string) error {
	cur := s.Config().ModelSettings
	next := pruneModels(cur, func(ref string) bool {
		pid, _ := splitModel(ref)
		return pid != providerID
	})
	_, err := s.saveModelsLocked(ctx, next)
	return err
}

func (s *Service) maybeDefaultVoice(providerID, rawURL string) {
	def := voiceModels[originOfURL(rawURL)]
	if def == "" {
		return
	}
	var saved int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM ai_workspace_models`).Scan(&saved); err != nil || saved > 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.config.VoiceModel == "" {
		s.config.VoiceModel = qualifyModel(providerID, def)
	}
}

// use tells whether a model of this provider is chosen for something.
func (c ModelSettings) use(providerID string) bool {
	chosen := slices.Concat(slices.Collect(maps.Keys(c.Models)), c.ImageModels, []string{c.VoiceModel, c.WordsModel, c.DecisionModel})
	return slices.ContainsFunc(chosen, func(ref string) bool {
		pid, _ := splitModel(ref)
		return ref != "" && pid == providerID
	})
}

// currentEndpoints has a fingerprint of the address of each provider, also of those that
// are turned off: their models have to be there when they are back.
func (s *Service) currentEndpoints() map[string]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]string, len(s.providers)+len(s.inactive))
	for id, p := range s.providers {
		out[id] = p.endpointHash
	}
	for _, p := range s.inactive {
		out[p.ID] = p.endpointHash
	}
	return out
}

func (s *Service) saveModels(ctx context.Context, choices ModelSettings) (Config, error) {
	s.saving.Lock()
	defer s.saving.Unlock()
	return s.saveModelsLocked(ctx, choices)
}

func (s *Service) saveModelsLocked(ctx context.Context, choices ModelSettings) (Config, error) {
	raw, err := json.Marshal(choices)
	if err != nil {
		return Config{}, err
	}
	epRaw, err := json.Marshal(s.currentEndpoints())
	if err != nil {
		return Config{}, err
	}
	_, err = s.db.ExecContext(ctx, `INSERT INTO ai_workspace_models(singleton,settings,endpoints) VALUES (1,?,?)
		ON CONFLICT(singleton) DO UPDATE SET settings=excluded.settings, endpoints=excluded.endpoints`, raw, epRaw)
	if err != nil {
		return Config{}, err
	}
	// Keep legacy table updated when legacy single provider is active.
	if s.legacyBase != "" {
		_, _ = s.db.ExecContext(ctx, `INSERT INTO ai_model_settings(provider,settings) VALUES (?,?)
			ON CONFLICT(provider) DO UPDATE SET settings=excluded.settings`, s.modelKey[:], raw)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.config.ModelSettings = choices
	return s.config, nil
}

func (s *Service) models(w http.ResponseWriter, r *http.Request) {
	catalog, problems, ok := s.available(w, r)
	if !ok {
		return
	}
	for i := range catalog {
		if m := &catalog[i]; m.price != nil {
			m.Price = m.price.shown()
		} else if listed, ok := s.find(r.Context(), m.ID); ok && (m.Chat || m.Decision) {
			m.Price = listed.Price.shown()
		}
	}
	wire.Write(w, 200, ModelCatalog{Config: s.Config(), Models: catalog, Problems: problems})
}

func (s *Service) putModels(w http.ResponseWriter, r *http.Request) {
	if !s.Config().Configured {
		refuse(w, errDisabled)
		return
	}
	// A page from before an update leaves out what it does not know.
	now := s.Config()
	choices := ModelSettings{VoiceModel: now.VoiceModel, WordsModel: now.WordsModel, DecisionModel: now.DecisionModel, Advanced: now.Advanced, Cheap: now.Cheap}
	if !wire.Read(w, r, &choices, 256<<10) {
		return
	}
	if choices.Models == nil || choices.ImageModels == nil {
		wire.Fail(w, 400, "Invalid model settings.")
		return
	}
	// Only accept models that reachable providers offer now; preserve already-saved
	// models on providers that are temporarily unreachable.
	catalog, problems, ok := s.available(w, r)
	if !ok {
		return
	}
	unreachable := make(map[string]bool, len(problems))
	for _, p := range problems {
		unreachable[p.ID] = true
	}
	if err := choices.validateWith(catalog, unreachable, now.ModelSettings); err != nil {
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

// available asks every active provider for its models. It answers a request that fails.
func (s *Service) available(w http.ResponseWriter, r *http.Request) ([]AvailableModel, []ProviderProblem, bool) {
	if !s.Config().Configured {
		refuse(w, errDisabled)
		return nil, nil, false
	}
	ctx, done, err := s.begin(r)
	if err != nil {
		refuse(w, err)
		return nil, nil, false
	}
	defer done()
	catalog, problems, err := s.listAllModels(ctx)
	if err != nil {
		refuseProvider(ctx, w, err)
		return nil, nil, false
	}
	s.keepCatalog(catalog, problems...)
	return catalog, problems, true
}

// effort is the thinking level that a chat model works with when a message chooses none.
func (c ModelSettings) effort(model string) string {
	if model == c.Model {
		return c.DefaultEffort
	}
	return c.Efforts[model]
}

func (c ModelSettings) validateWith(catalog []AvailableModel, unreachable map[string]bool, previous ModelSettings) error {
	byID := make(map[string]AvailableModel, len(catalog))
	for _, m := range catalog {
		byID[m.ID] = m
	}
	isUnreachable := func(id string) bool {
		if len(unreachable) == 0 {
			return false
		}
		pid, _ := splitModel(id)
		return unreachable[pid]
	}
	for id, levels := range c.Models {
		if isUnreachable(id) && previous.Models[id] != nil {
			if levels == nil || !validLevels(levels, nil) {
				return errors.New("Choose distinct thinking levels supported by each enabled chat model.")
			}
			continue
		}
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
		kept := isUnreachable(id) && slices.Contains(previous.ImageModels, id)
		if (!kept && !byID[id].Image) || images[id] {
			return errors.New("Choose distinct available image models. Reload models if the provider list changed.")
		}
		images[id] = true
	}
	if len(images) == 0 && c.ImageModel != "" || len(images) > 0 && !images[c.ImageModel] {
		return errors.New("Choose an enabled default image model.")
	}
	if c.VoiceModel != "" && !(isUnreachable(c.VoiceModel) && previous.VoiceModel == c.VoiceModel) && !byID[c.VoiceModel].Voice {
		return errors.New("Choose an available voice model. Reload models if the provider list changed.")
	}
	if c.WordsModel != "" && !(isUnreachable(c.WordsModel) && previous.WordsModel == c.WordsModel) && !byID[c.WordsModel].Chat {
		return errors.New("Choose an available model for suggested words. Reload models if the provider list changed.")
	}
	if c.DecisionModel != "" && !(isUnreachable(c.DecisionModel) && previous.DecisionModel == c.DecisionModel) {
		m := byID[c.DecisionModel]
		if !m.Decision && !m.Chat {
			return errors.New("Choose an available decision or chat model. Reload models if the provider list changed.")
		}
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
