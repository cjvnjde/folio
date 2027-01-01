package ai

import (
	"bytes"
	"encoding/base64"
	"net/http"
	"path"
	"slices"
	"strings"

	"folio/internal/mcpclient"
	"folio/internal/tools"
)

// Pictures and generated files from MCP servers and the Python sandbox. The model
// sees pictures, and they stay in the chat like every other picture. One becomes a
// file in the vault only when the model saves it with save_file: a search or
// computation can produce intermediate outputs that belong into no note. Many
// servers give only an address, and always for a sound. The model gets such a file
// with download.

// received is a picture or generated data file returned by a server or sandbox.
type received struct {
	ID   string `json:"id"`
	Data []byte `json:"data"`
	// Name and Type are set for sandbox outputs (such as plots or CSV/JSON/TXT files).
	// Empty Type means a server picture whose MIME type is detected from Data.
	Name string `json:"name,omitempty"`
	Type string `json:"type,omitempty"`
}

func (p received) isImage() bool {
	return p.Type == "" || strings.HasPrefix(p.Type, "image/")
}

func (p received) extension() string {
	switch p.Type {
	case "image/png":
		return "png"
	case "image/jpeg":
		return "jpeg"
	case "text/csv":
		return "csv"
	case "text/tab-separated-values":
		return "tsv"
	case "application/json":
		return "json"
	case "text/plain":
		return "txt"
	}
	if p.isImage() {
		return strings.TrimPrefix(http.DetectContentType(p.Data), "image/")
	}
	switch ext := strings.TrimPrefix(strings.ToLower(path.Ext(p.Name)), "."); ext {
	case "csv", "tsv", "json", "txt":
		return ext
	}
	return "txt"
}

// So much of them is there to be saved, for one message.
const receivedBytes = 64 << 20

// shownAs is how the model knows a picture.
func shownAs(id string) string { return "Picture " + id }

// lookAt adds the pictures of a result to its fields.
func (w *work) lookAt(sent []mcpclient.Picture, fields tools.Fields) (list []received) {
	if len(sent) == 0 {
		return nil
	}
	if w.unseen != "" {
		fields["shown"] = "Not shown, because " + w.unseen
	}
	var about []tools.Fields
	for _, p := range sent {
		list = append(list, received{ID: p.ID, Data: p.Data})
		about = append(about, tools.Fields{"picture": p.ID, "width": p.Size.X, "height": p.Size.Y})
	}
	if _, ok := w.tool(saveFile.Name); ok {
		fields["pictures"] = about
	}
	return list
}

// hasShownPicture reports whether a picture with this ID is already visible
// in the current conversation context (not yet evicted by unsee).
func (w *work) hasShownPicture(id string) bool {
	label := shownAs(id) + ":"
	for _, m := range w.seen() {
		if m.text() == label && len(m.pictures()) > 0 {
			return true
		}
	}
	for _, m := range w.toolHistory {
		if m.text() == label && len(m.pictures()) > 0 {
			return true
		}
	}
	return false
}

// receive keeps the pictures and generated files of a result, and returns the
// images that the model sees of them. Pictures already visible in context are
// kept in w.received for save_file without injecting duplicate image messages.
func (w *work) receive(list []received) (media []tools.Media) {
	added := map[string]bool{}
	for _, p := range list {
		w.received = append(slices.DeleteFunc(w.received, func(old received) bool { return old.ID == p.ID }), p)
		if !p.isImage() || w.unseen != "" || added[p.ID] || w.hasShownPicture(p.ID) {
			continue
		}
		one := tools.Media{Path: shownAs(p.ID), Type: http.DetectContentType(p.Data), Data: p.Data}
		if len(p.Data) > maxMedia {
			small, err := tools.Preview(bytes.NewReader(p.Data))
			if err != nil {
				continue
			}
			one.Type, one.Data = "image/jpeg", small
		}
		added[p.ID] = true
		media = append(media, one)
	}
	size := 0
	for i, p := range slices.Backward(w.received) {
		if size += len(p.Data); size > receivedBytes {
			w.received = slices.Clone(w.received[i+1:])
			break
		}
	}
	return media
}

// sent finds a picture or generated file from a server or sandbox, including
// pictures from an earlier message of the chat (as the model saw them).
func (w *work) sent(id string) (received, bool) {
	for _, p := range w.received {
		if p.ID == id {
			return p, true
		}
	}
	for _, m := range slices.Backward(w.seen()) {
		if m.text() != shownAs(id)+":" {
			continue
		}
		_, encoded, _ := strings.Cut(m.pictures()[0], ";base64,")
		data, err := base64.StdEncoding.DecodeString(encoded)
		return received{ID: id, Data: data}, err == nil
	}
	return received{}, false
}

// saveFile makes a file of one, at once and for the same reasons as makePicture.
var saveFile = tools.Define(tools.Tool{
	Name: "save_file",
	Description: "Save a picture or generated file returned by a server or run_python as a new file, if it belongs into a note or the owner wants to have it. When a server gave an address, use download. " +
		"The owner sees it only when you show it: in a note with attach_file and embed, or with its path in the text that you write.",
	Activity: "Saving a file…", Did: "Saved", Needs: []tools.Scope{tools.Write},
}, func(c *tools.Call, in struct {
	From string `json:"from" jsonschema:"An ID from pictures or files of the result"`
	Name string `json:"name" jsonschema:"A few words for the file name"`
}) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok || r.given == nil {
		return nil, problem("unsupported", "Files can only be saved in a chat.")
	}
	return r.saveFile(c, in.From, in.Name)
})

func (r recorder) saveFile(c *tools.Call, from, name string) (tools.Fields, error) {
	if tools.OnTheWeb(from) {
		// Before there was download, this took addresses. Older instructions of the owner can still say so.
		return c.Download(from, "", name)
	}
	id := strings.TrimSpace(from)
	id = strings.TrimSpace(strings.TrimPrefix(id, "Picture "))
	id = strings.TrimSpace(strings.TrimPrefix(id, "File "))
	item, ok := r.given(id)
	if !ok {
		return nil, problem("not_found", "There is no such file any more. The IDs are in pictures or files of a result. Run the tool again to get it.")
	}
	e, ok := c.SameFile(item.Data)
	if !ok {
		ext := item.extension()
		title := stripMatchingExt(name, ext)
		if title == "" && item.Name != "" {
			title = stripMatchingExt(item.Name, ext)
		}
		var err error
		if e, err = r.hang(c.Unused(title, ext), item.Data); err != nil {
			return nil, err
		}
		r.put(e)
	}
	return tools.Fields{"id": e.ID, "path": e.Path}, nil
}

func stripMatchingExt(name, ext string) string {
	trimmed := strings.TrimSpace(name)
	dot := "." + ext
	if len(trimmed) > len(dot) && strings.EqualFold(trimmed[len(trimmed)-len(dot):], dot) {
		return trimmed[:len(trimmed)-len(dot)]
	}
	if ext == "jpeg" && len(trimmed) > 4 && strings.EqualFold(trimmed[len(trimmed)-4:], ".jpg") {
		return trimmed[:len(trimmed)-4]
	}
	return trimmed
}
