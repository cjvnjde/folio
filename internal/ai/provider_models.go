package ai

import (
	"context"
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"time"
)

var errCatalog = errors.New("The AI provider returned an invalid or oversized model list.")

// listModels gives everything that the provider offers. OpenRouter leaves the
// models that write down speech out of its list and has another one for them.
// Without that one, nothing tells which models can do it, so any of them may.
func (p *openAI) listModels(ctx context.Context) ([]AvailableModel, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	models, err := p.modelsAt(ctx, "/models")
	if err != nil {
		return nil, err
	}
	voices, err := p.modelsAt(ctx, "/audio/transcriptions/models")
	if err != nil {
		for i := range models {
			models[i].Voice = true
		}
		return models, nil
	}
	at := make(map[string]int, len(models))
	for i, m := range models {
		at[m.ID] = i
	}
	for _, voice := range voices {
		if i, ok := at[voice.ID]; ok {
			models[i].Voice = true
		} else {
			models = append(models, AvailableModel{ID: voice.ID, Voice: true, Levels: []string{}})
		}
	}
	return models, nil
}

func (p *openAI) modelsAt(ctx context.Context, path string) ([]AvailableModel, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.endpoint+path, nil)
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
		Data  []AvailableModel `json:"data"`
		Error *struct{}        `json:"error"`
	}
	// Enforce the entry cap while decoding, before allocating the entire list.
	seen := make(map[string]bool)
	entries := json.UnmarshalFunc(func(raw []byte, dst *AvailableModel) error {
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
func parseModel(raw jsontext.Value) (AvailableModel, error) {
	var wire struct {
		ID               string         `json:"id"`
		Efforts          []string       `json:"reasoning_efforts"`
		SupportedEfforts []string       `json:"supported_reasoning_efforts"`
		ThinkingLevels   []string       `json:"thinking_levels"`
		Capabilities     jsontext.Value `json:"capabilities"`
		ContextLength    jsontext.Value `json:"context_length"`
	}
	if json.Unmarshal(raw, &wire) != nil || !validName(wire.ID, 512) {
		return AvailableModel{}, errCatalog
	}
	var caps struct {
		Chat      *bool    `json:"chat"`
		Image     *bool    `json:"image_generation"`
		Reasoning *bool    `json:"reasoning"`
		Efforts   []string `json:"reasoning_efforts"`
	}
	if wire.Capabilities.Kind() == '{' && json.Unmarshal(wire.Capabilities, &caps) != nil {
		return AvailableModel{}, errCatalog
	}
	m := AvailableModel{ID: wire.ID, Chat: caps.Chat == nil || *caps.Chat, Image: caps.Image == nil || *caps.Image}
	// A list without it, or with something else there, is still a list of models.
	if json.Unmarshal(wire.ContextLength, &m.Window) != nil || m.Window < 0 {
		m.Window = 0
	}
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
		return AvailableModel{}, errCatalog
	}
	return m, nil
}
