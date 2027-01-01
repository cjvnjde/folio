package tools

import "folio/internal/vault"

type spellingArgs struct {
	ID      string `json:"id,omitempty" jsonschema:"Path or ID of a note to change only that note. Leave out to change spell check globally for the whole app"`
	Enabled bool   `json:"enabled" jsonschema:"Whether spell check is on"`
}

// Whether spell check is on for one note or for the whole app is kept in folio_state
// and not in the Markdown, so notes stay portable and have no app settings in them.
var setSpelling = Define(Tool{
	Name: "set_spelling",
	Description: "Turn spell check on or off for one note (with id) or globally for the whole app (without id), on all devices. " +
		"The Markdown stays as it is.",
	Activity: "Updating spell check…", Did: "Changed spell check for", Needs: []Scope{Write}, Changes: true,
}, func(c *Call, in spellingArgs) (Fields, error) {
	target := newFile
	if in.ID != "" {
		target = Target{in.ID, InPlace}
	}
	ch, done, err := c.Changes.Begin("set_spelling", in, target)
	if err != nil || done != nil {
		return done, err
	}
	if in.ID != "" && ch.Before.Kind != vault.KindNote {
		return nil, problem("invalid_arguments", "Only notes have per-note spell check.")
	}
	ch.Spelling = &SpellingChange{Enabled: in.Enabled}
	out, err := c.Changes.Apply(ch)
	if err != nil {
		return nil, err
	}
	out["enabled"] = in.Enabled
	if in.ID == "" {
		out["scope"] = "global"
	} else {
		out["scope"] = "note"
	}
	return out, nil
})
