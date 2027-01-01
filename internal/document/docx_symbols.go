package document

import "strconv"

// Word writes what somebody took from "Insert symbol" as a place in a font and not as a letter. The
// older fonts have their own order of signs, and Word adds 0xF000 to the places in them.

// The font Symbol, from 0x20 and from 0xA0: https://www.unicode.org/Public/MAPPINGS/VENDORS/ADOBE/symbol.txt
var (
	symbolLow = []rune(" !∀#∃%&∋()∗+,−./0123456789:;<=>?" +
		"≅ΑΒΧΔΕΦΓΗΙϑΚΛΜΝΟΠΘΡΣΤΥςΩΞΨΖ[∴]⊥_" +
		"‾αβχδεφγηιϕκλμνοπθρστυϖωξψζ{|}∼")
	symbolHigh = []rune("€ϒ′≤⁄∞ƒ♣♦♥♠↔←↑→↓" +
		"°±″≥×∝∂•÷≠≡≈…⏐⎯↵" +
		"ℵℑℜ℘⊗⊕∅∩∪⊃⊇⊄⊂⊆∈∉" +
		"∠∇®©™∏√⋅¬∧∨⇔⇐⇑⇒⇓" +
		"◊⟨®©™∑⎛⎜⎝⎡⎢⎣⎧⎨⎩⎪" +
		"�⟩∫⌠⎮⌡⎞⎟⎠⎤⎥⎦⎫⎬⎭")
)

// The signs of Wingdings that say something in a text, such as the marks in a table.
var wingdings = map[int]rune{
	0x4A: '☺', 0x4B: '😐', 0x4C: '☹', 0x6C: '●', 0x6E: '■', 0x6F: '□', 0x71: '❑', 0x75: '◆', 0x76: '❖',
	0x9F: '•', 0xA7: '▪', 0xA8: '◻', 0xD8: '➢', 0xDF: '←', 0xE0: '→', 0xE1: '↑', 0xE2: '↓', 0xE8: '➔',
	0xFB: '✗', 0xFC: '✓', 0xFD: '☒', 0xFE: '☑',
}

// symbolText is the letter for a place in a font. One that isn't known becomes "�", so that whoever
// reads the text sees that there is a sign.
func symbolText(font, place string) string {
	code, err := strconv.ParseUint(place, 16, 32)
	if err != nil {
		return ""
	}
	at := int(code)
	if at >= 0xF000 && at <= 0xF0FF {
		at -= 0xF000
	}
	switch font {
	case "Symbol":
		if i := at - 0x20; i >= 0 && i < len(symbolLow) {
			return string(symbolLow[i])
		}
		if i := at - 0xA0; i >= 0 && i < len(symbolHigh) {
			return string(symbolHigh[i])
		}
	case "Wingdings":
		if sign, ok := wingdings[at]; ok {
			return string(sign)
		}
	default:
		// Other fonts have their signs where Unicode has them, besides those that Word moved.
		if at == int(code) && (at < 0xE000 || at > 0xF8FF) && at >= 0x20 {
			return string(rune(at))
		}
	}
	return "�"
}
