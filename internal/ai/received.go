package ai

import (
	"bytes"
	"encoding/base64"
	"net/http"
	"slices"
	"strings"

	"folio/internal/mcpclient"
	"folio/internal/tools"
)

// Pictures of MCP servers. The model sees the pictures, and they stay in the chat
// like every other picture. One becomes a file only when the model saves it: a search can
// bring many, and most of them belong into no note. Many servers give only an address, and
// always for a sound. The model gets such a file with download.

// received is a picture as a server sent it.
type received struct {
	ID   string `json:"id"`
	Data []byte `json:"data"`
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
		list = append(list, received{p.ID, p.Data})
		about = append(about, tools.Fields{"picture": p.ID, "width": p.Size.X, "height": p.Size.Y})
	}
	if _, ok := w.tool(saveFile.Name); ok {
		fields["pictures"] = about
	}
	return list
}

// receive keeps the pictures of a result, and returns what the model sees of them.
func (w *work) receive(list []received) (media []tools.Media) {
	for _, p := range list {
		w.received = append(slices.DeleteFunc(w.received, func(old received) bool { return old.ID == p.ID }), p)
		if w.unseen != "" {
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

// sent finds a picture of a server, also from an earlier message of the chat. There it is
// as the model saw it.
func (w *work) sent(id string) ([]byte, bool) {
	for _, p := range w.received {
		if p.ID == id {
			return p.Data, true
		}
	}
	for _, m := range slices.Backward(w.seen()) {
		if m.text() != shownAs(id)+":" {
			continue
		}
		_, encoded, _ := strings.Cut(m.pictures()[0], ";base64,")
		data, err := base64.StdEncoding.DecodeString(encoded)
		return data, err == nil
	}
	return nil, false
}

// saveFile makes a file of one, at once and for the same reasons as makePicture.
var saveFile = tools.Define(tools.Tool{
	Name: "save_file",
	Description: "Save a picture that a tool of a server returned as a new file, if it belongs into a note or the owner wants to have it. When the server gave an address, use download. " +
		"The owner sees it only when you show it: in a note with attach_file and embed, or with its path in the text that you write.",
	Activity: "Saving a file…", Did: "Saved", Needs: []tools.Scope{tools.Write},
}, func(c *tools.Call, in struct {
	From string `json:"from" jsonschema:"A picture from pictures of the result"`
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
		// Before there was download, this took addresses. Saved prompts can still say so.
		return c.Download(from, "", name)
	}
	data, ok := r.given(strings.TrimSpace(strings.TrimPrefix(from, "Picture ")))
	if !ok {
		return nil, problem("not_found", "There is no such picture any more. The IDs are in pictures of a result. Call the tool of the server again to get it.")
	}
	e, ok := c.SameFile(data)
	if !ok {
		var err error
		if e, err = r.hang(c.Unused(name, strings.TrimPrefix(http.DetectContentType(data), "image/")), data); err != nil {
			return nil, err
		}
		r.put(e)
	}
	return tools.Fields{"id": e.ID, "path": e.Path}, nil
}
