package ai

import (
	"errors"
	"net/http"
	"path"
	"strings"

	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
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
	paths := map[string]string{}
	for id, e := range w.entries {
		if !e.Deleted && e.Kind != vault.KindFolder {
			paths[id] = e.Path
		}
	}
	for _, id := range links.NewIndex(paths).Files(text, w.in.Document) {
		if tools.IsCanvas(paths[id]) {
			w.in.Canvases = append(w.in.Canvases, paths[id])
			w.shown[id] = true
		}
	}
}

// A view is a picture or PDF in the conversation, which a tool returned.
type view struct {
	path string
	size int
}

// show puts what the tools returned after their results. Of a canvas or picture
// only the newest view stays.
func (w *work) show(media []tools.Media) {
	for _, m := range media {
		w.hide(m.Path, "(There is a newer picture below.)")
		part := imagePart(m.Type, m.Data)
		if m.Type == "application/pdf" {
			part = filePart(path.Base(m.Path), m.Type, m.Data)
		}
		w.mediaBytes += len(m.Data)
		w.toolHistory = append(w.toolHistory, message{
			Role: "user", view: &view{m.Path, len(m.Data)}, Content: []contentPart{textPart(m.Path + ":"), part},
		})
	}
}

// hide replaces the view of a file by a remark, or all views without a name.
func (w *work) hide(name, remark string) (hidden bool) {
	for i, m := range w.toolHistory {
		if m.view == nil || name != "" && m.view.path != name {
			continue
		}
		w.hideAt(i, remark)
		hidden = true
	}
	return hidden
}

func (w *work) hideAt(i int, remark string) {
	view := w.toolHistory[i].view
	w.mediaBytes -= view.size
	w.toolHistory[i] = message{Role: "user", Content: view.path + ": " + remark}
}

// refusedPictures tells whether to ask again without the pictures of the tools.
// Not every model can see, and providers don't say which.
func (w *work) refusedPictures(err error) bool {
	status, ok := errors.AsType[statusError](err)
	if !ok || status.code < 400 || status.code >= 500 || status.code == http.StatusUnauthorized || status.code == http.StatusPaymentRequired || passes(err) {
		return false
	}
	return w.unsee("you can't see pictures or files.")
}

// unsee takes away the pictures and PDFs of the tools and shows no more of them.
func (w *work) unsee(reason string) bool {
	if !w.hide("", "(Not shown, because "+reason+")") {
		return false
	}
	w.unseen = reason
	return true
}
