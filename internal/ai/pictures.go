package ai

import (
	"context"
	"fmt"
	"io"
	"path"
	"strings"

	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
)

// How a problem starts when the image model gave none.
const noPicture = "There is no picture. "

// How many pictures one message can have made. Each takes time and money.
const maxPictures = 4

// makePicture is the image model in a chat. The picture is saved as a new file at
// once, and not with the changes of the run: it touches nothing that is there, the
// owner sees it while the assistant goes on, and a run that starts again after a
// restart doesn't pay for it twice. So this is no tool that Changes something. The
// daily cleanup takes the pictures that no chat or note has anymore.
var makePicture = tools.Define(tools.Tool{
	Name: "make_picture",
	Description: "Make a photo, poster or illustration with an image model, or change a copy of one with source, if the owner asks for it. Not for a diagram, chart or canvas. " +
		"The owner sees it below your answer, so don't show or link it there. It is a new file: if it belongs into a note, use attach_file with embed. Make one unless the owner wants more.",
	Activity: "Making a picture…", Did: "Made", Needs: []tools.Scope{tools.Write},
}, func(c *tools.Call, in pictureArgs) (tools.Fields, error) {
	r, ok := c.Changes.(recorder)
	if !ok || r.paint == nil {
		return nil, problem("unsupported", "Pictures can only be made in a chat.")
	}
	return r.makePicture(c, in)
})

type pictureArgs struct {
	Prompt string `json:"prompt" jsonschema:"All that the image model learns: what to show, or what to change and keep, with a fitting style, light and format"`
	Name   string `json:"name" jsonschema:"A few words for the file name"`
	Source string `json:"source,omitempty" jsonschema:"ID or path of the picture to change"`
}

// studio is what a run needs to make pictures. Without an image model, paint is nil.
type studio struct {
	paint   func(ctx context.Context, prompt string, source *picture) (picture, error)
	hang    func(name string, data []byte) (vault.Entry, error) // saves one, or another file
	given   func(id string) (received, bool)                    // finds one that a server or sandbox sent
	painted int                                                 // calls so far
	brush   string                                              // the image model
	paid    []spending                                          // by the current call
	// The ID of the picture that the current call made before the server started again.
	painting string
}

func (s *Service) studio() studio {
	model := s.Config().ImageModel
	if model == "" {
		return studio{hang: s.addFile}
	}
	return studio{brush: model, hang: s.addFile, paint: func(ctx context.Context, prompt string, source *picture) (picture, error) {
		ctx, cancel := context.WithTimeoutCause(ctx, s.requestTimeout, errTimeout)
		defer cancel()
		prov, raw, err := s.providerFor(model)
		if err != nil {
			return picture{}, err
		}
		p, err := prov.generateImage(ctx, raw, prompt, source)
		if err != nil && ctx.Err() != nil {
			err = context.Cause(ctx)
		}
		return p, err
	}}
}

func (r recorder) makePicture(c *tools.Call, in pictureArgs) (tools.Fields, error) {
	if err := r.mayPaint(in.Prompt); err != nil {
		return nil, err
	}
	var source *picture
	if in.Source != "" {
		found, err := c.Find(tools.Target{Ref: in.Source, State: tools.InPlace})
		if err != nil {
			return nil, err
		}
		original, err := r.picture(found.ID)
		if err != nil {
			return nil, err
		}
		source = &original
	}
	made, e, err := r.paintNew(c, in.Prompt, in.Name, source)
	if err != nil {
		return nil, err
	}
	return tools.Fields{"id": e.ID, "path": e.Path, "width": made.size.X, "height": made.size.Y}, nil
}

// withPictures adds the pictures that were made to the answer in a comment. A chat keeps
// them beside its text.
func (w *work) withPictures(reply string) string {
	if w.thread == "" {
		return reply
	}
	for _, one := range w.activity {
		if one.Picture == nil {
			continue
		}
		if e, ok := w.entries[one.Picture.ID]; ok && !e.Deleted {
			name := strings.TrimSuffix(path.Base(e.Path), path.Ext(e.Path))
			reply += "\n\n!" + links.Named(name, w.in.Document, e.Path)
		}
	}
	return strings.TrimSpace(reply)
}

// mayPaint checks what the image model gets to read, and counts the calls.
func (r recorder) mayPaint(prompt string) error {
	if strings.TrimSpace(prompt) == "" || strings.ContainsRune(prompt, 0) {
		return problem("invalid_arguments", "Describe the picture in prompt.")
	}
	if r.painted++; r.painted > maxPictures {
		return problem("limit", fmt.Sprintf("One message can have %d pictures. Offer to make more after the next one.", maxPictures))
	}
	return nil
}

// paintNew has a picture made and saves it as a new file.
func (r recorder) paintNew(c *tools.Call, prompt, name string, source *picture) (picture, vault.Entry, error) {
	made, err := r.paint(c.Context, prompt, source)
	if c.Context.Err() != nil {
		return picture{}, vault.Entry{}, c.Context.Err()
	}
	if err != nil {
		return picture{}, vault.Entry{}, problem("failed", noPicture+err.Error())
	}
	r.paid = append(r.paid, spending{ModelRolePicture, r.brush, made.used})
	e, err := r.hang(c.Unused(name, made.extension()), made.data)
	if err != nil {
		return picture{}, vault.Entry{}, err
	}
	r.put(e)
	return made, e, nil
}

// picture reads one that an image model gets. A photo can be larger than what such a
// model takes, so it gets a smaller copy of that.
func (s *staged) picture(id string) (picture, error) {
	f, e, err := s.Asset(id)
	if _, ok := tools.AsProblem(err); ok {
		return picture{}, err
	}
	unfit := problem("unsupported", "This is not a picture that can be changed. Use a PNG, JPEG, GIF or WebP.")
	if err != nil {
		return picture{}, unfit
	}
	defer f.Close()
	if e.Size <= maxImageBytes {
		data := make([]byte, e.Size)
		if _, err := io.ReadFull(io.NewSectionReader(f, 0, e.Size), data); err != nil {
			return picture{}, err
		}
		if p, ok := parsePicture(data); ok {
			return p, nil
		}
	}
	if data, err := tools.Preview(f); err == nil {
		if p, ok := parsePicture(data); ok {
			return p, nil
		}
	}
	return picture{}, unfit
}
