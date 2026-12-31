package document

import (
	"context"
	"fmt"
	"html"
	"image"
	_ "image/gif"  // image.DecodeConfig
	_ "image/jpeg" // image.DecodeConfig
	_ "image/png"  // image.DecodeConfig
	"io"
	"net/http"
	"strings"

	_ "golang.org/x/image/bmp"  // image.DecodeConfig
	_ "golang.org/x/image/webp" // image.DecodeConfig
)

const (
	// A picture has its size within this. Before it, a photo can have a small one of itself.
	maxPictureHead = 1 << 20
	// maxPictureHeads caps what is unpacked of all pictures to learn their sizes.
	maxPictureHeads = 64 << 20
	// Office counts lengths in units of which an inch has 914,400, and a browser in pixels of
	// which it has 96.
	emuPerPixel = 914_400 / 96
)

// Looks are the formats that Look can show.
var Looks = []Format{FormatDOCX, FormatXLSX, FormatPPTX, FormatEPUB}

// View is a document to look at. It comes from the same readers as the text for the search
// and the assistant, so both say the same, and has the shape and the pictures besides.
type View struct {
	Format Format
	Title  string
	Parts  []Part
}

// Part is a slide, a chapter, a sheet, or what is below a heading of a Word file. It has the
// place of its text in what ExtractSections gives.
type Part struct {
	Name string
	// Level is that of the heading in a Word file, from 1.
	Level int
	// HTML has only plain elements, without styles or scripts. The names of its pictures are
	// for ReadPicture. That of a slide is without the title.
	HTML string
	// Pictures are those of a slide, which has them beside its text.
	Pictures []Picture
	// Notes are those of the speaker, as HTML.
	Notes  string
	Hidden bool
	// Columns are the letters of the columns of a sheet, and Rows its rows that aren't empty.
	Columns []string
	Rows    []Row
	// More says that the sheet has more than its Rows and Columns.
	More bool
}

// Row is a row of a sheet.
type Row struct {
	Number int
	Cells  []string // without the empty ones at its end
}

// Picture is a picture in a document, with the size in pixels that it has there.
type Picture struct {
	Name, Alt     string
	Width, Height int
}

// Look reads a document for somebody who looks at it.
func Look(ctx context.Context, format Format, data []byte) (View, error) {
	var (
		doc   Document
		parts []Part
		err   error
	)
	switch format {
	case FormatDOCX:
		doc, parts, err = readDOCX(ctx, data, true)
	case FormatXLSX:
		doc, parts, err = readXLSX(ctx, data, XLSXOptions{}, true)
	case FormatPPTX:
		doc, parts, err = readPPTX(ctx, data, true)
	case FormatEPUB:
		doc, parts, err = readEPUB(ctx, data, true)
	default:
		return View{}, ErrUnsupported
	}
	if err != nil {
		return View{}, err
	}
	return View{Format: doc.Format, Title: doc.Title, Parts: parts}, nil
}

// pictureTypes are what every browser shows. A drawing of Windows (EMF, WMF) is not among them.
var pictureTypes = map[string]bool{"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "image/bmp": true}

// ReadPicture gives a picture of a document by its name in the View, and its type.
func ReadPicture(file io.ReaderAt, size int64, name string) (data []byte, mediaType string, err error) {
	z, err := safeZipOf(file, size)
	if err != nil {
		return nil, "", err
	}
	data, err = z.read(name)
	if err != nil {
		return nil, "", err
	}
	mediaType = http.DetectContentType(data)
	if !pictureTypes[mediaType] {
		return nil, "", ErrUnsupported
	}
	return data, mediaType, nil
}

// album knows the pictures of an archive.
type album struct {
	z     *safeZip
	sizes map[string]image.Point // zero for one that can't be shown
	heads int64                  // how much of them was unpacked
}

func albumOf(z *safeZip) *album { return &album{z: z, sizes: map[string]image.Point{}} }

type countingReader struct {
	io.Reader
	n *int64
}

func (r countingReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	*r.n += int64(n)
	return n, err
}

// size is how large a picture is in its file, or zero for one that no browser shows.
func (a *album) size(name string) image.Point {
	if size, ok := a.sizes[name]; ok {
		return size
	}
	size := image.Point{}
	if f, ok := a.z.lookup(name); ok && f.Flags&1 == 0 && a.heads < maxPictureHeads {
		if rc, err := f.Open(); err == nil {
			head := countingReader{io.LimitReader(rc, maxPictureHead), &a.heads}
			if config, _, err := image.DecodeConfig(head); err == nil {
				size = image.Pt(config.Width, config.Height)
			}
			rc.Close()
		}
	}
	a.sizes[name] = size
	return size
}

// picture is one of the archive with the size that the document gives it, or its own. It is
// not ok for one that can't be shown.
func (a *album) picture(name, alt string, width, height int) (p Picture, ok bool) {
	own := a.size(name)
	if own.X <= 0 || own.Y <= 0 {
		return Picture{}, false
	}
	if width <= 0 || height <= 0 {
		width, height = own.X, own.Y
	}
	return Picture{Name: cleanZipPath(name), Alt: strings.Join(strings.Fields(alt), " "), Width: width, Height: height}, true
}

func (p Picture) html() string {
	return fmt.Sprintf(`<img src="%s" alt="%s" width="%d" height="%d">`, html.EscapeString(p.Name), html.EscapeString(p.Alt), p.Width, p.Height)
}

const noPicture = `<em>(A picture that can’t be shown here)</em>`

// isWebAddress tells the links that lead out of a document.
func isWebAddress(href string) bool {
	low := strings.ToLower(strings.TrimSpace(href))
	return strings.HasPrefix(low, "https://") || strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "mailto:")
}

// lookBlock is a paragraph, a point of a list or a table, as HTML.
type lookBlock struct {
	html string
	// A point has no element of its own yet, as that depends on what is around it.
	isPoint bool
	level   int
	ordered bool
	// list tells the lists apart. The numbers of one go on after a paragraph.
	list string
}

// htmlOf puts blocks together, and points into their lists.
func htmlOf(blocks []lookBlock) string {
	var out strings.Builder
	var open []lookBlock
	counted := map[string]int{}
	tag := func(b lookBlock) string {
		if b.ordered {
			return "ol"
		}
		return "ul"
	}
	closeList := func() {
		last := open[len(open)-1]
		open = open[:len(open)-1]
		out.WriteString("</li></" + tag(last) + ">")
	}
	for _, b := range blocks {
		if !b.isPoint {
			for len(open) > 0 {
				closeList()
			}
			out.WriteString(b.html)
			continue
		}
		for len(open) > 0 && open[len(open)-1].level > b.level {
			closeList()
		}
		if len(open) > 0 && open[len(open)-1].level == b.level && open[len(open)-1].ordered != b.ordered {
			closeList()
		}
		if len(open) > 0 && open[len(open)-1].level == b.level {
			out.WriteString("</li>")
		} else {
			start := ""
			if before := counted[b.list]; b.ordered && b.level == 0 && b.list != "" && before > 0 {
				start = fmt.Sprintf(` start="%d"`, before+1)
			}
			out.WriteString("<" + tag(b) + start + ">")
			open = append(open, b)
		}
		if b.ordered && b.level == 0 {
			counted[b.list]++
		}
		out.WriteString("<li>" + b.html)
	}
	for len(open) > 0 {
		closeList()
	}
	return out.String()
}

// lookCell is a cell of a table, as HTML.
type lookCell struct {
	html string
	span int
}

// tableHTML writes a table. Like in a note, the first row has the names of the columns.
func tableHTML(rows [][]lookCell) string {
	if len(rows) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("<table>")
	for i, row := range rows {
		name := "td"
		if i == 0 && len(rows) > 1 {
			name = "th"
		}
		b.WriteString("<tr>")
		for _, cell := range row {
			b.WriteString("<" + name)
			if cell.span > 1 {
				fmt.Fprintf(&b, ` colspan="%d"`, cell.span)
			}
			b.WriteString(">" + cell.html + "</" + name + ">")
		}
		b.WriteString("</tr>")
	}
	b.WriteString("</table>")
	return b.String()
}

// marks are how a piece of text looks.
type marks struct{ bold, italic, under, struck, raised, lowered bool }

func (m marks) tags() (names []string) {
	for _, mark := range []struct {
		on   bool
		name string
	}{{m.bold, "strong"}, {m.italic, "em"}, {m.under, "u"}, {m.struck, "s"}, {m.raised, "sup"}, {m.lowered, "sub"}} {
		if mark.on {
			names = append(names, mark.name)
		}
	}
	return names
}

var lookSigns = strings.NewReplacer("\n", "<br>", "\t", "\u2003")

// lookOf writes a piece of text as HTML.
func lookOf(text string, m marks) string {
	out := lookSigns.Replace(html.EscapeString(text))
	if strings.TrimSpace(text) == "" {
		return out
	}
	names := m.tags()
	for i := len(names) - 1; i >= 0; i-- {
		out = "<" + names[i] + ">" + out + "</" + names[i] + ">"
	}
	return out
}
