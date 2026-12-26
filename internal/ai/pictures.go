package ai

import (
	"context"
	"fmt"
	"io"
	"path"
	"regexp"
	"strings"

	"folio/internal/offset"
	"folio/internal/tools"
	"folio/internal/vault"
)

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

// studio is what a run needs to make pictures. Both are nil without an image model.
type studio struct {
	paint   func(ctx context.Context, prompt string, source *picture) (picture, error)
	hang    func(name string, p picture) (vault.Entry, error) // saves one
	painted int                                               // calls so far
	brush   string                                            // the image model
	paid    []spending                                        // by the current call
}

func (s *Service) studio() studio {
	model := s.Config().ImageModel
	if model == "" {
		return studio{}
	}
	return studio{brush: model, hang: s.addPicture, paint: func(ctx context.Context, prompt string, source *picture) (picture, error) {
		ctx, cancel := context.WithTimeoutCause(ctx, s.requestTimeout, errTimeout)
		defer cancel()
		p, err := s.provider.generateImage(ctx, model, prompt, source)
		if err != nil && ctx.Err() != nil {
			err = context.Cause(ctx)
		}
		return p, err
	}}
}

func (r recorder) makePicture(c *tools.Call, in pictureArgs) (tools.Fields, error) {
	if strings.TrimSpace(in.Prompt) == "" || strings.ContainsRune(in.Prompt, 0) {
		return nil, problem("invalid_arguments", "Describe the picture in prompt.")
	}
	if r.painted++; r.painted > maxPictures {
		return nil, problem("limit", fmt.Sprintf("One message can have %d pictures. Offer to make more after the next one.", maxPictures))
	}
	var source *picture
	if in.Source != "" {
		original, err := r.original(c, in.Source)
		if err != nil {
			return nil, err
		}
		source = &original
	}
	made, err := r.paint(c.Context, in.Prompt, source)
	if c.Context.Err() != nil {
		return nil, c.Context.Err()
	}
	if err != nil {
		return nil, problem("failed", "There is no picture. "+err.Error())
	}
	r.paid = append(r.paid, spending{ModelRolePicture, r.brush, made.used})
	e, err := r.hang(r.unusedName(c, in.Name, made.extension()), made)
	if err != nil {
		return nil, err
	}
	r.put(e)
	return tools.Fields{"id": e.ID, "path": e.Path, "width": made.size.X, "height": made.size.Y}, nil
}

// original reads the picture that the model wants to change. A photo can be larger
// than what an image model takes, so it gets a smaller copy of that.
func (r recorder) original(c *tools.Call, ref string) (picture, error) {
	found, err := c.Find(tools.Target{Ref: ref, State: tools.InPlace})
	if err != nil {
		return picture{}, err
	}
	f, e, err := r.Asset(found.ID)
	if _, ok := tools.AsProblem(err); ok {
		return picture{}, err
	}
	noPicture := problem("unsupported", "This is not a picture that can be changed. Use a PNG, JPEG, GIF or WebP.")
	if err != nil {
		return picture{}, noPicture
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
	return picture{}, noPicture
}

// What can't be in the name of a file, or would need an escape in Markdown.
var notInName = regexp.MustCompile(`[^\p{L}\p{N}\p{M} ,'’-]+`)

// unusedName is a path for a new picture: where the app keeps the attachments of the
// open note, and in a chat without one those of the root.
func (r recorder) unusedName(c *tools.Call, title, extension string) string {
	name := oneLine(notInName.ReplaceAllString(title, " "))
	if len(name) > 80 {
		name = offset.Left(name, 80)
	}
	if name = strings.Trim(name, " ,'’-"); name == "" {
		name = "Picture"
	}
	folder := c.Attachments
	if folder == "" {
		if note, ok := r.Lookup(c.Note); ok {
			folder = path.Dir(note.Path)
		}
		folder = path.Join(folder, "assets")
	}
	taken := map[string]bool{}
	tree, _ := r.Tree()
	for _, e := range tree {
		if !e.Deleted {
			taken[strings.ToLower(e.Path)] = true
		}
	}
	full := path.Join(folder, name+"."+extension)
	for n := 2; taken[strings.ToLower(full)]; n++ {
		full = path.Join(folder, fmt.Sprintf("%s (%d).%s", name, n, extension))
	}
	return full
}
