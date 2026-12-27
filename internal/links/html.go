package links

import (
	"bytes"
	"regexp"

	"github.com/yuin/goldmark/v2/text"
	"golang.org/x/net/html"
)

// tagPath is the attribute of each tag that leads to a file, as Folio shows it.
var tagPath = map[string]string{"a": "href", "img": "src"}

var (
	pathTag   = regexp.MustCompile(`(?i)<(?:a|img)[\s/]`)
	attribute = regexp.MustCompile(`([^\s"'>/=][^\s>/=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)))?`)
)

// tagSites finds the paths in the tags of HTML. Lines are where it is in src.
func tagSites(src []byte, lines []text.Index) []site {
	if len(lines) == 0 {
		return nil
	}
	first := lines[0].Start
	raw := src[first:lines[len(lines)-1].Stop]
	if !pathTag.Match(raw) {
		return nil
	}
	// What is between the lines isn't HTML, such as the ">" of a quote.
	raw = bytes.Clone(raw)
	for i, line := range lines[1:] {
		for at := lines[i].Stop; at < line.Start; at++ {
			raw[at-first] = ' '
		}
	}
	var out []site
	tokens := html.NewTokenizer(bytes.NewReader(raw))
	for at := 0; ; {
		kind := tokens.Next()
		if kind == html.ErrorToken {
			return out
		}
		tag := raw[at : at+len(tokens.Raw())]
		if kind == html.StartTagToken || kind == html.SelfClosingTagToken {
			name, _ := tokens.TagName()
			if path := attributeSpan(tag, 1+len(name), tagPath[string(name)]); path.start < path.end {
				path.start += first + at
				path.end += first + at
				out = append(out, site{at: first + at, span: path})
			}
		}
		at += len(tag)
	}
}

// attributeSpan is the path in an attribute of a tag. From is the end of the tag's name.
func attributeSpan(tag []byte, from int, name string) span {
	if name == "" {
		return span{}
	}
	for _, m := range attribute.FindAllSubmatchIndex(tag[from:], -1) {
		if !bytes.EqualFold(tag[from+m[2]:from+m[3]], []byte(name)) {
			continue
		}
		for value := 4; value < len(m); value += 2 {
			if m[value] >= 0 {
				start := from + m[value]
				return span{start: start, end: start + pathEnd(tag[start:from+m[value+1]], false), html: true, bare: value == 8}
			}
		}
		break // only the first one counts
	}
	return span{}
}
