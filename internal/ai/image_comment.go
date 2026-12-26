package ai

import (
	"fmt"
	"net/http"
	"slices"
	"strings"

	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
)

// A comment on a picture is a run like any other comment. Its passage is the link to
// the picture, which can lead to a changed copy afterwards.

const picturePolicy = `
# The picture
The comment is about the picture that editable shows. It goes along, and picture has its size in pixels. Answer questions, critiques and requests for advice in words. To show it larger or smaller on the page, use resize_block. When the latest comment clearly asks for a change that has to repaint the picture itself, call edit_image once with a self-contained instruction that keeps everything else. If you don't have edit_image, say that an image model can be chosen in Settings → AI.
For simple marks on top of the picture (lines, arrows, boxes, circles, underlines, highlights, crossing out, freehand strokes, short labels) call draw_on_image once with every mark. Place them precisely on what the owner refers to, without covering it. Pick a color that stands out unless the owner names one. picture.marks are those drawn earlier, with their bounding boxes from 0 to 1000. To move, restyle or delete one, put its ID in remove and add its replacement to marks. Match each ID by kind, color and position. Every earlier mark that the latest comment does not mention stays: never list it in remove. Leave a gap between labels, arrows and other marks, using the given label size. Prefer draw_on_image over edit_image whenever such marks do what the owner asks.
`

// With these a comment on a picture can change something.
var onPicture = []string{resizeBlock.Name, editImage.Name, drawOnImage.Name}

var errPicture = requestError{http.StatusConflict, "The picture changed. Open it again and send your comment once more."}

// subject is the picture that a comment is about.
type subject struct {
	vault.Entry // as the passage shows it now
	was         vault.Entry
	marks       int
}

// seenPicture is what the model learns about it beside the picture itself.
type seenPicture struct {
	Width  int          `json:"width"`
	Height int          `json:"height"`
	Labels string       `json:"labels"`
	Marks  []PlacedMark `json:"marks,omitempty"`
}

// showPicture adds the picture of the comment to the input.
func (w *work) showPicture() error {
	if w.Picture == nil {
		return nil
	}
	e, ok := w.staged.Lookup(w.Picture.ID)
	if !ok || e.Deleted || e.Hash != w.Picture.Hash ||
		!slices.Equal(links.NewIndex(w.paths()).Files(w.scope, w.in.Document), []string{e.ID}) {
		return errPicture
	}
	p, err := w.picture(e.ID)
	if err != nil {
		return requestError{400, "Choose a PNG or JPEG within the image size limits."}
	}
	if err := w.load(e, 0); err != nil {
		return err
	}
	w.about = &subject{Entry: e, was: e, marks: len(w.Picture.Marks)}
	// The true proportions let the model draw squares and circles.
	w.in.Picture = &seenPicture{p.size.X, p.size.Y, labelSize(p.size.X, p.size.Y), w.Picture.Marks}
	return nil
}

// Changing the picture is a change of the passage, so it is made with the others at
// the end of the run. The copy itself is saved at once, like any new picture.
var editImage = tools.Define(tools.Tool{
	Name:        "edit_image",
	Description: "Make a changed copy of this picture with an image model, only when the owner asks to modify it. The page then shows the copy, and the original stays as a file. The app links both below your answer.",
	Activity:    "Changing the picture…", Did: "Changed", Needs: []tools.Scope{tools.Write}, Changes: true,
}, func(c *tools.Call, in editImageArgs) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok || r.about == nil || r.paint == nil {
		return nil, problem("unsupported", "There is no picture to change here.")
	}
	return r.editImage(c, in)
})

type editImageArgs struct {
	Prompt string `json:"prompt" jsonschema:"All that the image model learns beside the picture: what to change, and what to keep"`
}

func (r recorder) editImage(c *tools.Call, in editImageArgs) (tools.Fields, error) {
	if len(r.sizes) > 0 || r.drawing != nil {
		return nil, errMixed
	}
	if err := r.mayPaint(in.Prompt); err != nil {
		return nil, err
	}
	copied, ok := r.Lookup(r.painting)
	if r.painting == "" {
		source, err := r.picture(r.about.ID)
		if err != nil {
			return nil, err
		}
		if _, copied, err = r.paintNew(c, in.Prompt, "Edited image", &source); err != nil {
			return nil, err
		}
	} else if !ok || copied.Deleted {
		return nil, problem("not_found", "The changed copy is gone.")
	}
	d := r.drafts[r.page]
	at := d.now(r.spans[0])
	before := d.Text[at.From:at.To]
	after := links.NewIndex(r.paths()).Repoint(before, d.Path, r.about.ID, copied.ID)
	if before == after {
		return nil, problem("unsupported", "The page shows this picture in a way that can't be changed. The copy is at "+copied.Path+".")
	}
	edit := tools.Difference(before, after)
	edit.From, edit.To = edit.From+at.From, edit.To+at.From
	if err := r.edit(r.page, []tools.Edit{edit}); err != nil {
		return nil, err
	}
	r.about.Entry = copied
	return tools.Fields{"id": copied.ID, "path": copied.Path}, nil
}

// withCopy adds the way back to the original to an answer.
func (w *work) withCopy(reply string) string {
	if w.about == nil || w.about.ID == w.about.was.ID {
		return reply
	}
	from := w.in.Document
	both := fmt.Sprintf("%s · %s", links.Named("Original image", from, w.about.was.Path), links.Named("Edited copy", from, w.about.Path))
	return strings.TrimSpace(reply + "\n\n" + both)
}
