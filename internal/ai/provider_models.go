package ai

import (
	"encoding/json/jsontext"
	"encoding/json/v2"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

var errCatalog = errors.New("The AI provider returned an invalid or oversized model list.")

// catalogError is for a list of models that didn't come.
func catalogError(err error) error {
	if status, ok := errors.AsType[statusError](err); ok {
		return fmt.Errorf("The model list returned HTTP %d. Check the provider URL and credentials.", status.code)
	}
	return errors.New("Could not load models. Check the provider URL and connection.")
}

// able notes what exactly the models of a list can do, and adds those that are new.
func able(models, list []AvailableModel, can func(*AvailableModel) *bool) []AvailableModel {
	for i := range models {
		*can(&models[i]) = false
	}
	return addAbility(models, list, can)
}

// addAbility sets can=true for models present in list, adding new models without
// clearing can on models that already advertised it.
func addAbility(models, list []AvailableModel, can func(*AvailableModel) *bool) []AvailableModel {
	at := make(map[string]int, len(models))
	for i := range models {
		at[models[i].ID] = i
	}
	for _, m := range list {
		i, ok := at[m.ID]
		if !ok {
			i = len(models)
			models = append(models, AvailableModel{ID: m.ID, Levels: []string{}, Window: m.Window, price: m.price})
			at[m.ID] = i
		} else {
			if models[i].price == nil && m.price != nil {
				models[i].price = m.price
			}
			if models[i].Window == 0 && m.Window > 0 {
				models[i].Window = m.Window
			}
		}
		*can(&models[i]) = true
	}
	return models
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
		Architecture     jsontext.Value `json:"architecture"`
		ContextLength    jsontext.Value `json:"context_length"`
		Pricing          jsontext.Value `json:"pricing"`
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
	var arch struct {
		OutputModalities []string `json:"output_modalities"`
	}
	if wire.Architecture.Kind() == '{' {
		_ = json.Unmarshal(wire.Architecture, &arch)
	}
	hasDecisionModality := slices.ContainsFunc(arch.OutputModalities, func(s string) bool {
		return strings.EqualFold(s, "decisions")
	})
	hasTextModality := slices.ContainsFunc(arch.OutputModalities, func(s string) bool {
		return strings.EqualFold(s, "text")
	})
	isDecision := hasDecisionModality || schemas.DefaultSupportsDecisions(wire.ID)
	isChat := caps.Chat == nil || *caps.Chat
	if caps.Chat == nil && isDecision && !hasTextModality {
		isChat = false
	}
	m := AvailableModel{ID: wire.ID, Chat: isChat, Image: caps.Image == nil || *caps.Image, Decision: isDecision, price: parsePrice(wire.Pricing)}
	// A list without it, or with something else there, is still a list of models.
	if json.Unmarshal(wire.ContextLength, &m.Window) != nil || m.Window < 0 {
		m.Window = 0
	}
	if (caps.Reasoning != nil && !*caps.Reasoning) || (isDecision && !isChat) {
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
