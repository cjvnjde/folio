package ai

import (
	"context"
	"encoding/json/v2"
	"errors"
	"path"
	"regexp"
	"strings"

	"folio/internal/links"
	"folio/internal/merge"
	"folio/internal/tools"
)

// A picture that the owner describes in the page itself is a run too, so it comes into
// the note also when they close the app. No chat model takes part in it: the run has a
// single step, the call that makes the picture.

// The most that goes around the link in the text, such as the indent of a list.
const maxAround = 4 << 10

var errNoPictures = requestError{400, "Choose an image model in Settings → AI."}

// newPlace is the place for the new picture in the text, in bytes.
func (q RunRequest) newPlace() (tools.Span, bool) {
	p := q.NewPicture
	if p.From < 0 || p.To < p.From || len(p.Before)+len(p.After) > maxAround || strings.ContainsRune(p.Before+p.After, 0) {
		return tools.Span{}, false
	}
	before, err := merge.Slice(q.Text, 0, p.From)
	if err != nil {
		return tools.Span{}, false
	}
	replaced, err := merge.Slice(q.Text, p.From, p.To)
	return tools.Span{From: len(before), To: len(before) + len(replaced)}, err == nil
}

// paintInto makes the picture and puts it into the note.
func (s *Service) paintInto(ctx context.Context, w *work, send func(RunEvent)) (RunEvent, error) {
	w.send = send
	if w.paint == nil {
		return RunEvent{}, errNoPictures
	}
	args, err := json.Marshal(pictureArgs{Prompt: strings.TrimSpace(w.Prompt + "\n\n" + w.NewPicture.Format), Name: firstWords(w.Prompt)})
	if err != nil {
		return RunEvent{}, err
	}
	call := toolCall{ID: "picture", Type: "function"}
	call.Function.Name, call.Function.Arguments = makePicture.Name, string(args)
	w.journal.next()
	if _, err := w.addResults(ctx, completion{ToolCalls: []toolCall{call}}); err != nil {
		return RunEvent{}, err
	}
	var made struct {
		Path    string `json:"path"`
		Message string `json:"message"` // of a problem
	}
	answer, _ := w.toolHistory[len(w.toolHistory)-1].Content.(string)
	if err := json.Unmarshal([]byte(answer), &made); err != nil {
		return RunEvent{}, err
	}
	if made.Path == "" {
		return RunEvent{}, errors.New(strings.TrimPrefix(made.Message, noPicture))
	}
	at, _ := w.newPlace()
	link := "!" + links.Named(strings.TrimSuffix(path.Base(made.Path), path.Ext(made.Path)), w.in.Document, made.Path)
	r := recorder{changes: &w.changes}
	if err := r.edit(w.page, []tools.Edit{{Span: at, Text: w.NewPicture.Before + link + w.NewPicture.After}}); err != nil {
		return RunEvent{}, err
	}
	final := RunEvent{Reply: link, Cost: s.bill(ctx, w.spent)}
	final.Edits, _ = w.proposal()
	return final, nil
}

var lastWord = regexp.MustCompile(`\s+\S*$`)

// firstWords names a picture after how its description starts. The name is also what
// the note says about the picture.
func firstWords(prompt string) string {
	name := []rune(oneLine(notInName.ReplaceAllString(prompt, " ")))
	if len(name) <= 60 {
		return string(name)
	}
	cut := lastWord.ReplaceAllString(string(name[:61]), "")
	return string([]rune(cut)[:min(len([]rune(cut)), 60)])
}
