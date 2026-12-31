package document

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html/charset"
)

func parseEPUB(ctx context.Context, data []byte) (Document, error) {
	z, err := openSafeZip(data)
	if err != nil {
		return Document{}, err
	}
	encrypted := epubEncrypted(z)

	opfPath, err := epubOPFPath(z)
	if err != nil {
		return Document{}, err
	}
	opfXML, err := z.read(opfPath)
	if err != nil {
		if errors.Is(err, errMissingEntry) {
			return Document{}, ErrBroken
		}
		return Document{}, err
	}
	opfDir := path.Dir(opfPath)
	if opfDir == "." {
		opfDir = ""
	}

	title, spinePaths, err := parseEPUBOPF(opfXML, opfDir, z)
	if err != nil {
		return Document{}, err
	}
	if len(spinePaths) == 0 {
		if len(encrypted) > 0 {
			return Document{}, ErrLocked
		}
		return Document{}, ErrBroken
	}
	// The bytes of an encrypted chapter would come out as text without a meaning.
	if slices.ContainsFunc(spinePaths, func(p string) bool { return encrypted[strings.ToLower(p)] }) {
		return Document{}, ErrLocked
	}

	doc := Document{
		Format: FormatEPUB,
		Title:  cleanTitle(title),
		Unit:   "chapter",
	}

	totalBytes := 0
	chapterNum, readable := 0, 0
	for _, cp := range spinePaths {
		if err := ctx.Err(); err != nil {
			return Document{}, err
		}
		raw, err := z.read(cp)
		if errors.Is(err, errMissingEntry) {
			continue
		}
		if err != nil {
			return Document{}, err
		}
		chTitle, md, err := convertHTML(withEndTags(asUTF8(raw)))
		if errors.Is(err, ErrTooLarge) {
			return Document{}, ErrTooLarge
		}
		if err != nil {
			md = "(This chapter is damaged, so it can't be read.)"
		} else if md == "" {
			continue // a cover, or a page with pictures only
		} else {
			readable++
		}
		chapterNum++
		label := fmt.Sprintf("Chapter %d", chapterNum)
		totalBytes += len(label) + len(md) + 16
		if totalBytes > textLimit {
			return Document{}, ErrTooLarge
		}
		if doc.Title == "" && chTitle != "" {
			doc.Title = cleanTitle(chTitle)
		}
		doc.Sections = append(doc.Sections, Section{
			Label: label,
			Name:  cleanTitle(chTitle),
			Text:  md,
		})
	}
	if readable == 0 {
		if len(encrypted) > 0 {
			return Document{}, ErrLocked
		}
		return Document{}, ErrBroken
	}
	return doc, nil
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

func parseEPUBOPF(data []byte, opfDir string, z *safeZip) (title string, spinePaths []string, err error) {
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
			return "", nil, ErrBroken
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
					manifest[id] = opfItem{href: resolveRelPath(opfDir, href), mediaType: mt}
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
	return title, spinePaths, nil
}

func isEPUBContentDoc(item opfItem) bool {
	switch item.mediaType {
	case "application/xhtml+xml", "text/html", "application/x-dtbook+xml":
		return true
	}
	ext := strings.ToLower(path.Ext(item.href))
	return ext == ".xhtml" || ext == ".html" || ext == ".htm"
}
