package vault

import (
	"cmp"
	"io/fs"
	"math/big"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

var identifier = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

func ValidID(id string) bool { return identifier.MatchString(id) }

var uuid = regexp.MustCompile(`(?i)^([0-9a-f]{32}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$`)

// LinksTo reports whether page, the part after /n/ in an address, stands for
// the file. It is the file's ID or a name and a code, as in launch-plan-k3f9x2.
// The code is the end of the ID in base 36, at least six characters of it. The
// name can be out of date. web/src/vault/address.ts builds the same addresses.
func LinksTo(page, id string) bool {
	if page == id {
		return true
	}
	code := strings.ToLower(page[strings.LastIndexByte(page, '-')+1:])
	if len(code) < 6 || uuid.MatchString(page) || !uuid.MatchString(id) {
		return false
	}
	n, _ := new(big.Int).SetString(strings.ReplaceAll(id, "-", ""), 16)
	full := n.Text(36)
	return strings.HasSuffix(strings.Repeat("0", 25-len(full))+full, code)
}

func ValidPath(p string) bool {
	if !fs.ValidPath(p) || len(p) > 4095 || strings.ContainsAny(p, `\:`) || strings.IndexFunc(p, unicode.IsControl) >= 0 {
		return false
	}
	for part := range strings.SplitSeq(p, "/") {
		if strings.HasPrefix(part, ".") || len(part) > 255 {
			return false
		}
		if dec, err := url.PathUnescape(part); err == nil && (strings.HasPrefix(dec, ".") || strings.ContainsAny(dec, `/\`)) {
			return false
		}
	}
	return true
}

// FileKind tells whether a file with this path is a note or an attachment.
func FileKind(p string) Kind {
	if strings.EqualFold(path.Ext(p), ".md") {
		return KindNote
	}
	return KindAsset
}
func parentPath(p string) string {
	d := path.Dir(p)
	if d == "." {
		return ""
	}
	return d
}
func nested(p, dir string) bool { return dir == "" || strings.HasPrefix(p, dir+"/") }
func natural(a, b string) int {
	for len(a) > 0 && len(b) > 0 {
		if a[0] >= '0' && a[0] <= '9' && b[0] >= '0' && b[0] <= '9' {
			i, j := 0, 0
			for i < len(a) && a[i] >= '0' && a[i] <= '9' {
				i++
			}
			for j < len(b) && b[j] >= '0' && b[j] <= '9' {
				j++
			}
			x, y := strings.TrimLeft(a[:i], "0"), strings.TrimLeft(b[:j], "0")
			if n := cmp.Or(cmp.Compare(len(x), len(y)), strings.Compare(x, y), cmp.Compare(i, j)); n != 0 {
				return n
			}
			a, b = a[i:], b[j:]
			continue
		}
		x, i := utf8.DecodeRuneInString(a)
		y, j := utf8.DecodeRuneInString(b)
		if n := cmp.Compare(unicode.ToLower(x), unicode.ToLower(y)); n != 0 {
			return n
		}
		a, b = a[i:], b[j:]
	}
	return cmp.Compare(len(a), len(b))
}

// SortEntries puts folders first, and then goes by path as a person would.
func SortEntries(entries []Entry) {
	slices.SortFunc(entries, func(a, b Entry) int {
		if (a.Kind == KindFolder) != (b.Kind == KindFolder) {
			if a.Kind == KindFolder {
				return -1
			}
			return 1
		}
		if n := natural(a.Path, b.Path); n != 0 {
			return n
		}
		return strings.Compare(a.ID, b.ID)
	})
}
