package document

import (
	"bytes"
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	xhtml "golang.org/x/net/html"
	"golang.org/x/net/html/charset"

	"folio/internal/markup"
)

func parseEPUB(ctx context.Context, data []byte) (Document, error) {
	doc, _, err := readEPUB(ctx, data, false)
	return doc, err
}

// readEPUB reads a book, and with look also what its chapters look like.
func readEPUB(ctx context.Context, data []byte, look bool) (Document, []Part, error) {
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, nil, err
	}
	encrypted := epubEncrypted(z)

	opfPath, err := epubOPFPath(z)
	if err != nil {
		return Document{}, nil, err
	}
	opfXML, err := z.read(opfPath)
	if err != nil {
		if errors.Is(err, errMissingEntry) {
			return Document{}, nil, ErrBroken
		}
		return Document{}, nil, err
	}
	opfDir := path.Dir(opfPath)
	if opfDir == "." {
		opfDir = ""
	}

	title, spinePaths, contents, err := parseEPUBOPF(opfXML, opfDir, z)
	if err != nil {
		return Document{}, nil, err
	}
	if len(spinePaths) == 0 {
		if len(encrypted) > 0 {
			return Document{}, nil, ErrLocked
		}
		return Document{}, nil, ErrBroken
	}
	// The bytes of an encrypted chapter would come out as text without a meaning.
	if slices.ContainsFunc(spinePaths, func(p string) bool { return encrypted[strings.ToLower(p)] }) {
		return Document{}, nil, ErrLocked
	}

	doc := Document{
		Format: FormatEPUB,
		Title:  cleanTitle(title),
		Unit:   "chapter",
	}

	var parts []Part
	var names map[string]string
	var album *album
	if look {
		album = albumOf(z)
		names = epubContents(z, contents)
	}
	plates := "" // Pages with pictures only have no number. They go along with the next chapter.

	totalBytes, looks := 0, 0
	chapterNum, readable := 0, 0
	for _, cp := range spinePaths {
		if err := ctx.Err(); err != nil {
			return Document{}, nil, err
		}
		raw, err := z.read(cp)
		if errors.Is(err, errMissingEntry) {
			continue
		}
		if err != nil {
			return Document{}, nil, err
		}
		page := withEndTags(asUTF8(raw))
		chTitle, md, err := convertHTML(page)
		if errors.Is(err, ErrTooLarge) {
			return Document{}, nil, ErrTooLarge
		}
		if err != nil {
			md = "(This chapter is damaged, so it can't be read.)"
		} else if md == "" {
			if look { // a cover, or a page with pictures only
				plates += chapterLook(page, path.Dir(cp), album).HTML
			}
			continue
		} else {
			readable++
		}
		chapterNum++
		label := fmt.Sprintf("Chapter %d", chapterNum)
		totalBytes += len(label) + len(md) + 16
		if totalBytes > textLimit {
			return Document{}, nil, ErrTooLarge
		}
		if doc.Title == "" && chTitle != "" {
			doc.Title = cleanTitle(chTitle)
		}
		doc.Sections = append(doc.Sections, Section{
			Label: label,
			Name:  cleanTitle(chTitle),
			Text:  md,
		})
		if look {
			part := Part{HTML: "<p><em>" + html.EscapeString(md) + "</em></p>"}
			if err == nil {
				part = chapterLook(page, path.Dir(cp), album)
			}
			part.HTML = plates + part.HTML
			plates = ""
			// Many books give all chapters the title of the book.
			if part.Name = cmp.Or(names[cp], part.Name); part.Name == "" && cleanTitle(chTitle) != doc.Title {
				part.Name = cleanTitle(chTitle)
			}
			if looks += len(part.HTML); looks > maxUnpackedBytes {
				return Document{}, nil, ErrTooLarge
			}
			parts = append(parts, part)
		}
	}
	if look && len(parts) > 0 {
		parts[len(parts)-1].HTML += plates
	}
	if readable == 0 {
		if len(encrypted) > 0 {
			return Document{}, nil, ErrLocked
		}
		return Document{}, nil, ErrBroken
	}
	return doc, parts, nil
}

var xmlEncoding = regexp.MustCompile(`^\s*<\?xml[^>]*?\sencoding=["']([\w.:-]+)["']`)

// asUTF8 reads a chapter of an old book, which can have another encoding.
func asUTF8(chapter []byte) []byte {
	if utf8.Valid(chapter) {
		return chapter
	}
	encoding, _, _ := charset.DetermineEncoding(chapter, "")
	if label := xmlEncoding.FindSubmatch(chapter); label != nil {
		if named, _ := charset.Lookup(string(label[1])); named != nil {
			encoding = named
		}
	}
	text, err := encoding.NewDecoder().Bytes(chapter)
	if err != nil {
		return chapter
	}
	return text
}

// Comments and CDATA have no tags. An attribute has quotes in XHTML: in HTML, the slash of
// <a href=x/> belongs to the address.
var selfClosing = regexp.MustCompile(`(?s)<!--.*?-->|<!\[CDATA\[.*?\]\]>|<([A-Za-z][\w:.-]*)((?:[^<>"'=]|=\s*"[^"]*"|=\s*'[^']*')*)/>`)

// Elements that have no end tag in HTML either.
var voidElements = []string{"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

// withEndTags writes the empty elements of XHTML as HTML knows them. <title/> is a start tag
// there, and takes the whole chapter for the title.
func withEndTags(xhtml []byte) []byte {
	return selfClosing.ReplaceAllFunc(xhtml, func(tag []byte) []byte {
		parts := selfClosing.FindSubmatch(tag)
		if len(parts[1]) == 0 || slices.Contains(voidElements, strings.ToLower(string(parts[1]))) {
			return tag
		}
		return fmt.Appendf(nil, "<%s%s></%s>", parts[1], parts[2], parts[1])
	})
}

// epubEncrypted lists the files that META-INF/encryption.xml names as encrypted, in lower
// case. The fonts of many free books are only made hard to copy, and don't count.
func epubEncrypted(z *safeZip) map[string]bool {
	data, err := z.read("META-INF/encryption.xml")
	if err != nil {
		return nil
	}
	files := map[string]bool{}
	dec := xml.NewDecoder(bytes.NewReader(data))
	inEnc := false
	algo, uri := "", ""
	for {
		tok, err := dec.Token()
		if err != nil {
			return files
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "EncryptedData":
				inEnc = true
				algo, uri = "", ""
			case "EncryptionMethod":
				if inEnc {
					algo = xmlAttr(v, "Algorithm")
				}
			case "CipherReference":
				if inEnc {
					uri = xmlAttr(v, "URI")
				}
			}
		case xml.EndElement:
			if v.Name.Local == "EncryptedData" {
				inEnc = false
				if algo != "http://www.idpf.org/2008/embedding" && algo != "http://ns.adobe.com/pdf/enc#RC" {
					files[strings.ToLower(resolveRelPath("", uri))] = true
				}
			}
		}
	}
}

func epubOPFPath(z *safeZip) (string, error) {
	if data, err := z.read("META-INF/container.xml"); err == nil {
		dec := xml.NewDecoder(bytes.NewReader(data))
		for {
			tok, err := dec.Token()
			if err != nil {
				break
			}
			if se, ok := tok.(xml.StartElement); ok && se.Name.Local == "rootfile" {
				if fp := xmlAttr(se, "full-path"); fp != "" {
					p := resolveRelPath("", fp)
					if z.has(p) {
						return p, nil
					}
				}
			}
		}
	} else if !errors.Is(err, errMissingEntry) {
		return "", err
	}
	for _, p := range z.names {
		if strings.EqualFold(path.Ext(p), ".opf") {
			return p, nil
		}
	}
	return "", ErrBroken
}

type opfItem struct {
	href      string
	mediaType string
}

// epubContents reads the names of the chapters in the table of contents of a book.
func epubContents(z *safeZip, file string) map[string]string {
	data, err := z.read(file)
	if err != nil {
		return nil
	}
	names := map[string]string{}
	dir := path.Dir(file)
	add := func(href, name string) {
		chapter := resolveRelPath(dir, href)
		if name = cleanTitle(name); name != "" && names[chapter] == "" {
			names[chapter] = name
		}
	}
	if strings.EqualFold(path.Ext(file), ".ncx") {
		dec := xml.NewDecoder(bytes.NewReader(data))
		dec.CharsetReader = charset.NewReaderLabel
		name := ""
		for {
			tok, err := dec.Token()
			if err != nil {
				return names
			}
			se, ok := tok.(xml.StartElement)
			switch {
			case ok && se.Name.Local == "text":
				name, _ = readCharData(dec)
			case ok && se.Name.Local == "content":
				add(xmlAttr(se, "src"), name)
			}
		}
	}
	page := withEndTags(asUTF8(data))
	if markup.Tangled(page) {
		return nil
	}
	doc, err := xhtml.Parse(bytes.NewReader(page))
	if err != nil {
		return nil
	}
	for n := range doc.Descendants() {
		// There can be others, such as a list of the pictures.
		if n.Type == xhtml.ElementNode && n.Data == "nav" && markup.Attr(n, "epub:type") == "toc" {
			for link := range n.Descendants() {
				if link.Type == xhtml.ElementNode && link.Data == "a" {
					add(markup.Attr(link, "href"), markup.TextOf(link))
				}
			}
		}
	}
	return names
}

// parseEPUBOPF reads which chapters a book has, in which order, and which file has its table of
// contents.
func parseEPUBOPF(data []byte, opfDir string, z *safeZip) (title string, spinePaths []string, contents string, err error) {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.CharsetReader = charset.NewReaderLabel
	manifest := make(map[string]opfItem)
	var spineIDs []string
	inMetadata := false
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", nil, "", ErrBroken
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "metadata":
				inMetadata = true
			case "title":
				if inMetadata && title == "" {
					if t, err := readCharData(dec); err == nil {
						title = cleanTitle(t)
					}
				}
			case "item":
				id := xmlAttr(v, "id")
				href := xmlAttr(v, "href")
				mt := strings.ToLower(strings.TrimSpace(xmlAttr(v, "media-type")))
				if id != "" && href != "" {
					item := opfItem{href: resolveRelPath(opfDir, href), mediaType: mt}
					manifest[id] = item
					// Older readers get another kind of it.
					isNew := slices.Contains(strings.Fields(xmlAttr(v, "properties")), "nav")
					if isNew || contents == "" && mt == "application/x-dtbncx+xml" {
						contents = item.href
					}
				}
			case "itemref":
				if idref := xmlAttr(v, "idref"); idref != "" {
					spineIDs = append(spineIDs, idref)
				}
			}
		case xml.EndElement:
			if v.Name.Local == "metadata" {
				inMetadata = false
			}
		}
	}

	seen := make(map[string]bool)
	for _, idref := range spineIDs {
		item, ok := manifest[idref]
		if !ok || seen[item.href] || !isEPUBContentDoc(item) {
			continue
		}
		seen[item.href] = true
		spinePaths = append(spinePaths, item.href)
	}
	if len(spinePaths) == 0 {
		for _, p := range z.names {
			ext := strings.ToLower(path.Ext(p))
			if ext == ".xhtml" || ext == ".html" || ext == ".htm" {
				spinePaths = append(spinePaths, p)
			}
		}
		slices.Sort(spinePaths)
	}
	return title, spinePaths, contents, nil
}

func isEPUBContentDoc(item opfItem) bool {
	switch item.mediaType {
	case "application/xhtml+xml", "text/html", "application/x-dtbook+xml":
		return true
	}
	ext := strings.ToLower(path.Ext(item.href))
	return ext == ".xhtml" || ext == ".html" || ext == ".htm"
}
