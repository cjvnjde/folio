package vault

import (
	"bytes"
	"regexp"
	"strings"
)

// A note has its icon in one of two places: an emoji at the start of its file
// name, or a picture at IconPath. The picture counts if there are both.
// web/src/vault/titles.ts and paths.ts read the same.

const iconFolder = "assets/page-icons/"

// IconPath is where the picture is that a note has as its icon. It follows the ID,
// so it stays when the note gets another name or folder.
func IconPath(note string) string { return iconFolder + note + ".png" }

// iconPage returns the ID of the page that a picture is the icon of, or "".
func iconPage(p string) string {
	name, icon := strings.CutPrefix(p, iconFolder)
	page, png := strings.CutSuffix(name, ".png")
	if !icon || !png {
		return ""
	}
	return page
}

// Go has no class for emoji, so these are the blocks of Unicode that they come from.
const (
	emojiKey  = `[0-9#*]\x{FE0F}?\x{20E3}`
	emojiFlag = `[\x{1F1E6}-\x{1F1FF}]{1,2}`
	emojiSign = `[\x{A9}\x{AE}\x{203C}\x{2049}\x{2122}\x{2139}\x{2194}-\x{21AA}\x{231A}-\x{23FA}\x{24C2}\x{25AA}-\x{27BF}` +
		`\x{2934}\x{2935}\x{2B05}-\x{2B55}\x{3030}\x{303D}\x{3297}\x{3299}\x{1F000}-\x{1FAFF}]` +
		`[\p{M}\x{1F3FB}-\x{1F3FF}\x{E0020}-\x{E007F}]*` // variants, skin tones and regional flags
	oneEmoji = `(?:` + emojiKey + `|` + emojiFlag + `|` + emojiSign + `(?:\x{200D}` + emojiSign + `)*)`
)

var (
	emoji     = regexp.MustCompile(`^` + oneEmoji + `$`)
	emojiName = regexp.MustCompile(`^(` + oneEmoji + `) +(.+)$`)
)

// IsEmoji tells whether a text is one emoji and nothing else.
func IsEmoji(text string) bool { return emoji.MatchString(text) }

// SplitTitle takes the name of a note, without its extension, apart into the emoji
// that is its icon and its title.
func SplitTitle(name string) (icon, title string) {
	if m := emojiName.FindStringSubmatch(name); m != nil {
		return m[1], m[2]
	}
	return "", name
}

// Icon is the picture that a note gets as its icon, a PNG. Without data the note
// loses the one that it has.
type Icon struct{ Data []byte }

func (w *work) setIcon(note *item, data []byte) error {
	if note.Kind != KindNote {
		return reject("only notes have icons")
	}
	p := IconPath(note.ID)
	var h *item
	for id, other := range w.heads {
		if !other.Deleted && other.Path == p {
			h = w.touch(id)
			break
		}
	}
	if len(data) == 0 {
		if h != nil {
			h.Deleted, h.Unused, h.LifeAt = true, false, w.stamp
		}
		return nil
	}
	if h == nil {
		if w.s.occupied(p) {
			return reject("destination occupied by an unsupported file")
		}
		folder, err := w.folder(parentPath(p))
		if err != nil {
			return err
		}
		h = w.add(newID(), p, KindAsset)
		h.Parent = folder
	}
	h.Hash, h.Size, h.ContentAt = hash(data), int64(len(data)), w.stamp
	return w.s.saveBlob(h.Hash, bytes.NewReader(data))
}

// ofIcon tells whether an entry is the picture that this change makes the icon of a
// note, or a folder for it. It belongs to the note, also when a grant ends at the
// folder of the note: the ID of the note gives its path, and it can have no other.
func (w *work) ofIcon(h *item) bool {
	if w.b.Op.Icon == nil {
		return false
	}
	p := IconPath(w.b.Op.EntityID)
	return h.Path == p || h.Kind == KindFolder && w.s.items[h.ID] == nil && nested(p, h.Path)
}
