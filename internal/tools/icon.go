package tools

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"io"
	"math"
	"path"
	"slices"
	"strings"

	"golang.org/x/image/draw"

	"folio/internal/vault"
)

type iconArgs struct {
	refArgs
	Emoji  string `json:"emoji,omitempty" jsonschema:"One emoji as the icon"`
	Image  string `json:"image,omitempty" jsonschema:"ID or path of a picture in the vault as the icon: PNG, JPEG, GIF or WebP. The note gets a small copy of it"`
	CutOut bool   `json:"cutOut,omitempty" jsonschema:"Make the plain background around the subject of image transparent"`
	Remove bool   `json:"remove,omitempty" jsonschema:"Take the icon away"`
}

var setIcon = Define(Tool{
	Name: "set_icon",
	Description: "Give a note another icon, or take it away. Read the topic icons of guide before your first call. Give either emoji, image or remove. " +
		"An emoji is the start of the file name, so the path of the note changes with it, and links keep working.",
	Activity: "Changing an icon…", Did: "Changed the icon of", Needs: []Scope{Write, Read}, Changes: true,
}, func(c *Call, in iconArgs) (Fields, error) {
	given := 0
	for _, one := range []bool{in.Emoji != "", in.Image != "", in.Remove} {
		if one {
			given++
		}
	}
	if given != 1 {
		return nil, problem("invalid_arguments", "Give either emoji, image or remove.")
	}
	if in.Emoji != "" && !vault.IsEmoji(in.Emoji) {
		return nil, problem("invalid_arguments", "emoji has to be exactly one emoji. Give a picture as image.")
	}
	return c.change("set_icon", in, Target{in.ID, InPlace}, func(ch *Change) error {
		if ch.Before.Kind != vault.KindNote {
			return problem("unsupported", "Only notes have icons.")
		}
		ch.Icon = &vault.Icon{}
		if in.Image != "" {
			var err error
			if ch.Icon.Data, err = c.iconOf(in.Image, in.CutOut); err != nil {
				return err
			}
		}
		folder, name := path.Split(ch.Before.Path)
		extension := path.Ext(name)
		_, title := vault.SplitTitle(strings.TrimSuffix(name, extension))
		if in.Emoji != "" {
			title = in.Emoji + " " + title
		}
		ch.Kind, ch.Path = vault.OpKindMove, folder+title+extension
		return nil
	})
})

// iconOf makes an icon from a picture of the vault.
func (c *Call) iconOf(ref string, cut bool) ([]byte, error) {
	e, err := c.file(ref)
	if err != nil {
		return nil, err
	}
	unfit := problem("unsupported", "This can't be an icon. Use a picture in PNG, JPEG, GIF or WebP.")
	if e.Kind != vault.KindAsset {
		return nil, unfit
	}
	f, _, err := c.asset(e.ID, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	data, err := drawIcon(f, cut)
	if err != nil {
		return nil, unfit
	}
	return data, nil
}

// An icon is shown small, so a small PNG is enough. The app makes those that the
// owner uploads just as large: web/src/icons/pageIcons.tsx.
const iconSize = 192

func drawIcon(f io.ReaderAt, cut bool) ([]byte, error) {
	img, orientation, size, err := decode(f)
	if err != nil {
		return nil, err
	}
	// One of the owner's icons stays the same file, so that Folio knows it as that one.
	if same := io.NewSectionReader(f, 0, 1<<20); !cut && orientation <= 1 && max(size.X, size.Y) <= iconSize {
		if _, format, err := image.DecodeConfig(same); err == nil && format == "png" {
			return io.ReadAll(io.NewSectionReader(f, 0, same.Size()))
		}
	}
	icon := upright(img, orientation, size, iconSize, image.Transparent, draw.CatmullRom)
	if cut {
		large := image.NewNRGBA(image.Rectangle{})
		shown := upright(img, orientation, size, 2*iconSize, image.Transparent, draw.CatmullRom)
		large.Rect, large.Stride = shown.Rect, shown.Stride
		large.Pix = make([]byte, len(shown.Pix))
		draw.Draw(large, large.Rect, shown, image.Point{}, draw.Src)
		if subject := cutOut(large); !subject.Empty() {
			side := int(math.Ceil(float64(max(subject.Dx(), subject.Dy())) * 1.08))
			corner := subject.Min.Sub(image.Pt((side-subject.Dx())/2, (side-subject.Dy())/2))
			// What is left of the background outside of the subject stays away.
			square := image.NewNRGBA(image.Rect(0, 0, side, side))
			draw.Draw(square, subject.Sub(corner), large, subject.Min, draw.Src)
			fit := min(side, iconSize)
			icon = image.NewRGBA(image.Rect(0, 0, fit, fit))
			draw.CatmullRom.Scale(icon, icon.Rect, square, square.Rect, draw.Src, nil)
		}
	}
	var out bytes.Buffer
	err = png.Encode(&out, icon)
	return out.Bytes(), err
}

// cutOut makes a plain background transparent, because image models paint one: from
// the edges on, all that is close to the color there, with a soft outline. It returns
// where the subject is. A picture without a plain background stays as it is, and then
// there is none. cutOut in web/src/icons/pageIcons.tsx does the same.
func cutOut(img *image.NRGBA) image.Rectangle {
	const limit = 54
	width, height := img.Rect.Dx(), img.Rect.Dy()
	at := func(i int) color.NRGBA { return img.NRGBAAt(i%width, i/width) }
	var border []int
	for x := range width {
		border = append(border, x, x+(height-1)*width)
	}
	for y := 1; y < height-1; y++ {
		border = append(border, y*width, y*width+width-1)
	}
	median := func(channel func(color.NRGBA) uint8) float64 {
		var values []uint8
		for _, i := range border {
			values = append(values, channel(at(i)))
		}
		slices.Sort(values)
		return float64(values[len(values)/2])
	}
	r := median(func(c color.NRGBA) uint8 { return c.R })
	g := median(func(c color.NRGBA) uint8 { return c.G })
	b := median(func(c color.NRGBA) uint8 { return c.B })
	away := func(i int) float64 {
		c := at(i)
		return math.Hypot(math.Hypot(float64(c.R)-r, float64(c.G)-g), float64(c.B)-b)
	}
	plain := 0
	for _, i := range border {
		if away(i) < limit/2 {
			plain++
		}
	}
	if float64(plain) < 0.7*float64(len(border)) {
		return image.Rectangle{}
	}
	seen := make([]bool, width*height)
	var queue []int
	visit := func(i int) {
		if !seen[i] && away(i) < limit {
			seen[i] = true
			queue = append(queue, i)
		}
	}
	for _, i := range border {
		visit(i)
	}
	for len(queue) > 0 {
		i := queue[len(queue)-1]
		queue = queue[:len(queue)-1]
		x, y := i%width, i/width
		alpha := &img.Pix[img.PixOffset(x, y)+3]
		*alpha = uint8(math.Round(float64(*alpha) * min(1, max(0, (away(i)-limit/2)/(limit/2)))))
		if x > 0 {
			visit(i - 1)
		}
		if x < width-1 {
			visit(i + 1)
		}
		if y > 0 {
			visit(i - width)
		}
		if y < height-1 {
			visit(i + width)
		}
	}
	var subject image.Rectangle
	for i := range seen {
		if at(i).A > 24 {
			subject = subject.Union(image.Rect(i%width, i/width, i%width+1, i/width+1))
		}
	}
	return subject
}
