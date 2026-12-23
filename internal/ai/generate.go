package ai

import (
	"context"
	"encoding/json/v2"
	"strings"
)

func (s *Service) generate(ctx context.Context, w *work, send func(RunEvent)) (RunEvent, error) {
	w.ctx = ctx
	w.progress = func(label string) { send(RunEvent{Progress: label}) }
	notice := strings.Join(w.in.Omissions, " ")
	if notice != "" {
		send(RunEvent{Progress: notice})
	}
	answer, err := s.complete(ctx, w, func(delta string) { send(RunEvent{Delta: delta}) })
	if err != nil {
		return RunEvent{}, err
	}
	final := RunEvent{Reply: answer.Content}
	if len(answer.ToolCalls) != 0 {
		call := answer.ToolCalls[0].Function
		w.progress("Checking changes…")
		if call.Name == "update_vault" {
			final, err = w.plan(call.Arguments)
		} else {
			final.Reply, final.Edits, err = validate(w.regions, call.Arguments)
		}
		if err != nil {
			return RunEvent{}, err
		}
		size := len(*w.Text)
		for _, edit := range final.Edits {
			size += len(edit.Replacement) - len(edit.Expected)
		}
		if size > maxNoteBytes {
			return RunEvent{}, errBudget
		}
	}
	if notice != "" {
		final.Reply += "\n\nContext: " + notice
	}
	return final, nil
}

func (s *Service) complete(ctx context.Context, w *work, stream func(string)) (completion, error) {
	instructions := policy
	switch w.Theme {
	case "light":
		instructions += "Folio is currently in light mode. "
	case "dark":
		instructions += "Folio is currently in dark mode. "
	}
	query := completionRequest{Model: w.Model, ReasoningEffort: w.ReasoningEffort}
	query.Tools = append(query.Tools, applyEdits, searchVault, readNote, listTags, listTemplates, fillTemplate, readAttachment, openURL)
	if w.web.searchEnabled() {
		query.Tools = append(query.Tools, webSearch)
	}
	instructions += vaultPolicy + markupPolicy
	if len(w.in.Passages) > 0 {
		instructions += " The numbered @selection:N references in this instruction identify passages by regionId. Each passages[].text is separately editable. Only edit passages requested by the user. Keep comparison and reference passages unchanged. Never insert reference tokens into the note."
	} else if len(w.Passages) == 1 {
		instructions += " The numbered @selection reference in this instruction means the supplied selection. Use the supplied editable region IDs. Never insert the reference token into the note."
	}
	if w.in.Lines > 0 {
		instructions += snapshotPolicy
		query.Tools = append(query.Tools, searchPage, readPage)
	}
	if w.ThreadID == "" {
		instructions += commentPolicy + updatePolicy
		query.Tools = append(query.Tools, listComments, readComment, updateVault)
	}
	query.Messages = []message{{Role: "system", Content: instructions}, {Role: "user"}}
	remaining := 16 << 20
	for {
		if err := ctx.Err(); err != nil {
			return completion{}, err
		}
		// Rebuild the multimodal message after a tool read. Charge the bytes
		// actually sent on each call, including subsequent tool follow-ups.
		if w.mediaBytes > remaining {
			return completion{}, errCalls
		}
		remaining -= w.mediaBytes
		text, err := json.Marshal(w.in)
		if err != nil {
			return completion{}, errProvider
		}
		var content any = string(text)
		if len(w.media) > 0 {
			content = append([]any{map[string]any{"type": "text", "text": content}}, w.media...)
		}
		query.Messages[1].Content = content
		w.callsLeft--
		query.Messages = append(query.Messages[:2], w.toolHistory...)
		answer, err := s.provider.complete(ctx, query, stream)
		if err != nil || len(answer.ToolCalls) == 0 {
			return answer, err
		}
		if len(answer.ToolCalls) == 1 && (answer.ToolCalls[0].Function.Name == "apply_edits" || (answer.ToolCalls[0].Function.Name == "update_vault" && w.ThreadID == "")) {
			return answer, nil
		}
		if w.callsLeft == 0 {
			return completion{}, errCalls
		}
		if err := w.addResults(answer); err != nil {
			return completion{}, err
		}
	}
}
