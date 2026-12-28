package ai

import (
	"errors"
	"net/http"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/tools"
)

// listCanvases names the canvases of the page, or of the passage of a comment.
func (w *work) listCanvases() {
	text := w.Text
	if !w.inChat() {
		text = w.scope
	}
	if !strings.Contains(strings.ToLower(text), tools.CanvasExt) {
		return
	}
	paths := w.paths()
	for _, id := range links.NewIndex(paths).Files(text, w.in.Document) {
		if tools.IsCanvas(paths[id]) {
			w.in.Canvases = append(w.in.Canvases, paths[id])
			w.shown[id] = true
		}
	}
}

// A view is a picture in the conversation, which a tool returned.
type view struct{ path string }

// views are the pictures that the tools showed in this run, the oldest first.
func (w *work) views() (list []*message) {
	for i := range w.toolHistory {
		if w.toolHistory[i].view != nil {
			list = append(list, &w.toolHistory[i])
		}
	}
	return list
}

// show puts what the tools returned after their results. Of a canvas or picture
// only the newest view stays.
func (w *work) show(media []tools.Media) {
	for _, m := range media {
		for _, old := range w.views() {
			if old.view.path == m.Path {
				old.unsee("There is a newer picture below.")
			}
		}
		w.toolHistory = append(w.toolHistory, message{
			Role: "user", view: &view{m.Path}, Content: []contentPart{textPart(m.Path + ":"), imagePart(m.Type, m.Data)},
		})
	}
}

// refusedPictures tells whether to ask again without the pictures of the tools and of
// earlier messages. Not every model can see, and not every provider says which.
func (w *work) refusedPictures(err error) bool { return turnedDown(err) && w.unsee() }

// turnedDown tells whether a provider didn't like something in the request itself.
func turnedDown(err error) bool {
	status, ok := errors.AsType[statusError](err)
	return ok && status.code >= 400 && status.code < 500 && status.code != http.StatusUnauthorized && status.code != http.StatusPaymentRequired && !passes(err)
}

// unsee is for a model that can't see: it takes away all pictures but those that the owner
// sends now, and shows no more of them. The chat keeps them for another model.
func (w *work) unsee() bool {
	w.attempt.messages = slices.Clone(w.attempt.messages) // They can be its transcript too.
	list := slices.Concat(w.seen(), w.views())
	for _, m := range list {
		m.unsee("Not shown, because " + cannotSee)
	}
	if len(list) > 0 {
		w.unseen = cannotSee
	}
	return len(list) > 0
}
