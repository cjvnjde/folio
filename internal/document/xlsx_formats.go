package document

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// numberFormat is how a cell shows its number, where that is not the number as it is in the file:
// a date, a percentage, or a whole number with zeros before it. Every other format is nil.
type numberFormat struct {
	date dateKind
	// sections are for the numbers from zero on, for those below it, and for zero. A format can have
	// only the first one or two.
	sections []formatSection
}

// parseXLSXFormats gives the format of each style that a cell can have.
func parseXLSXFormats(z *safeZip, stylesPath string) ([]*numberFormat, error) {
	data, err := z.read(stylesPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	codes := map[int]string{9: "0%", 10: "0.00%"} // These two are in every spreadsheet.
	formats := make(map[int]*numberFormat)
	var cellXfs []*numberFormat
	inCellXfs := false

	dec := xml.NewDecoder(bytes.NewReader(data))
	for {
		tok, err := dec.Token()
		if errors.Is(err, io.EOF) {
			return cellXfs, nil
		}
		if err != nil {
			return cellXfs, nil
		}
		switch v := tok.(type) {
		case xml.StartElement:
			switch v.Name.Local {
			case "numFmt":
				if id, err := strconv.Atoi(xmlAttr(v, "numFmtId")); err == nil {
					codes[id] = xmlAttr(v, "formatCode")
				}
			case "cellXfs":
				inCellXfs = true
			case "xf":
				if inCellXfs {
					id, _ := strconv.Atoi(xmlAttr(v, "numFmtId"))
					format, known := formats[id]
					if !known {
						format = numberFormatOf(id, codes[id])
						formats[id] = format
					}
					cellXfs = append(cellXfs, format)
				}
			}
		case xml.EndElement:
			if v.Name.Local == "cellXfs" {
				inCellXfs = false
			}
		}
	}
}

// maxFormatCode is how long a format can be in Excel. Each cell gets the texts in it.
const maxFormatCode = 255

func numberFormatOf(id int, code string) *numberFormat {
	if date := classifyNumFmt(id, code); date != dateNone {
		return &numberFormat{date: date}
	}
	if len(code) > maxFormatCode {
		return nil
	}
	if sections := sectionsOf(code); slices.ContainsFunc(sections, func(s formatSection) bool { return s.ok }) {
		return &numberFormat{sections: sections}
	}
	return nil
}

// show writes the number of a cell as the spreadsheet does.
func (f *numberFormat) show(raw string, date1904 bool) string {
	number := formatXLSXNumber(raw)
	if f == nil {
		return number
	}
	value, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return number
	}
	if f.date != dateNone {
		return formatExcelDate(value, f.date, date1904)
	}
	// A spreadsheet doesn't know all digits of a larger number.
	if !(math.Abs(value) < 1e15) {
		return number
	}
	at := 0
	switch {
	case value < 0 && len(f.sections) > 1:
		at = 1
	case value == 0 && len(f.sections) > 2:
		at = 2
	}
	section := f.sections[at]
	text, ok := section.show(strings.TrimPrefix(number, "-"))
	if !ok {
		return number
	}
	// A section for numbers below zero has its own sign, such as -, ( or ▼. Without any, only its
	// color tells them apart in the spreadsheet, and Folio shows no colors.
	first := f.sections[0]
	if value < 0 && (at == 0 || section.before == first.before && section.after == first.after) {
		text = "-" + text
	}
	return text
}

// formatSection is a part of a format, such as the 0.00% in 0.00%;[Red]-0.00%.
type formatSection struct {
	ok            bool   // It is for a percentage or for zeros before a number.
	before, after string // what stands around the digits, with the %
	percent       bool
	zeros         int  // how many digits there are at least before the point
	grouped       bool // 1,234
	point         bool
	places, least int // how many digits there are behind the point, and how many of them stay if they are 0
}

var (
	// A text, a sign as it is, a space as wide as a sign, a sign that fills the cell, a color or a
	// condition, the digits, or any other sign.
	formatToken = regexp.MustCompile(`(?s)"[^"]*"?|\\.|[_*].|\[[^\]]*\]?|[0#?.,]+|.`)
	// What stands in brackets and doesn't show: a color, and the language of a format.
	formatColor = regexp.MustCompile(`(?i)^\[(?:black|blue|cyan|green|magenta|red|white|yellow|color ?\d+|\$-[^\]]*)\]$`)
)

// sectionsOf takes a format apart. It gives none if conditions choose between the sections.
func sectionsOf(code string) []formatSection {
	var sections []formatSection
	var section formatSection
	digits, other := "", false // other is something that only a full spreadsheet can show.
	literal := func(text string) {
		if digits == "" {
			section.before += text
		} else {
			section.after += text
		}
	}
	finish := func() {
		section.ok = !other && section.takeDigits(digits)
		sections = append(sections, section)
		section, digits, other = formatSection{}, "", false
	}
	for _, token := range formatToken.FindAllString(code, -1) {
		switch first := token[0]; {
		case token == ";":
			finish()
		case first == '"':
			literal(strings.Trim(token, `"`))
		case first == '\\' && len(token) > 1:
			literal(token[1:])
		case (first == '_' || first == '*') && len(token) > 1:
		case first == '[':
			if strings.ContainsAny(token, "<>=") {
				return nil
			}
			other = other || !formatColor.MatchString(token)
		case strings.IndexByte("0#?.,", first) >= 0:
			other = other || digits != ""
			digits = token
		case first == '%':
			other = other || section.percent
			section.percent = true
			literal(token)
		// Dates, fractions, powers of ten, the word General and the text of a cell.
		case first >= 'a' && first <= 'z', first >= 'A' && first <= 'Z', strings.IndexByte(`/@\_*`, first) >= 0:
			other = true
		default:
			literal(token)
		}
	}
	finish()
	return sections
}

// takeDigits reads the places for digits, such as #,##0.0#, and tells whether the section is one
// that Folio shows. Where a number has no digit, 0 shows a zero, # nothing and ? a space.
func (s *formatSection) takeDigits(digits string) bool {
	whole, places, point := strings.Cut(digits, ".")
	// A comma behind the digits divides by 1000.
	if strings.Trim(digits, ".,") == "" || strings.ContainsAny(places, ".,") || strings.Trim(whole, ",") != whole {
		return false
	}
	all := strings.ReplaceAll(whole, ",", "")
	if zero := strings.IndexByte(all, '0'); zero >= 0 {
		s.zeros = len(all) - zero
	}
	s.grouped, s.point = all != whole, point
	s.places, s.least = len(places), strings.LastIndexByte(places, '0')+1
	// Without a %, only zeros and nothing else, such as those of a postal code.
	return s.percent || s.zeros > 1 && s.zeros == len(digits) && s.before+s.after == ""
}

// show writes a number that isn't below zero. It is exact, because a spreadsheet rounds the digits
// that it has and not the binary number behind them: 1.005 becomes 1.01.
func (s formatSection) show(number string) (text string, ok bool) {
	value, isNumber := new(big.Rat).SetString(number)
	if !s.ok || !isNumber || !s.percent && !value.IsInt() {
		return "", false
	}
	if s.percent {
		value.Mul(value, big.NewRat(100, 1))
	}
	whole, places, _ := strings.Cut(value.FloatString(s.places), ".")
	for len(places) > s.least && places[len(places)-1] == '0' {
		places = places[:len(places)-1]
	}
	whole = strings.TrimLeft(whole, "0")
	whole = strings.Repeat("0", max(0, s.zeros-len(whole))) + whole
	if whole+places == "" {
		return "", false // A format such as #% shows no digit of a 0.
	}
	if s.grouped {
		for at := len(whole) - 3; at > 0; at -= 3 {
			whole = whole[:at] + "," + whole[at:]
		}
	}
	if s.point {
		whole += "."
	}
	return strings.TrimSpace(s.before + whole + places + s.after), true
}

type dateKind uint8

const (
	dateNone dateKind = iota
	dateOnly
	timeOnly
	dateTime
	// A length of time, which can be longer than a day.
	hours
	minutes
	seconds
)

var elapsedUnit = map[byte]dateKind{'h': hours, 'm': minutes, 's': seconds}

func classifyNumFmt(id int, code string) dateKind {
	switch {
	case id >= 14 && id <= 17, id >= 27 && id <= 31, id >= 34 && id <= 36, id >= 50 && id <= 58:
		return dateOnly
	case id == 46:
		return hours
	case id >= 18 && id <= 21, id == 32, id == 33, id == 45, id == 47:
		return timeOnly
	case id == 22:
		return dateTime
	}
	if code == "" {
		return dateNone
	}
	// Strip quoted strings, bracketed tags ([Red], [$-409]), and escaped chars. [h], [mm] or
	// [s] is a length of time.
	var clean strings.Builder
	inQuote, inBracket := false, false
	bracket := 0
	for i := 0; i < len(code); i++ {
		c := code[i]
		switch {
		case c == '"' && !inBracket:
			inQuote = !inQuote
		case inQuote:
		case c == '[':
			inBracket, bracket = true, i+1
		case c == ']' && inBracket:
			inBracket = false
			if unit := strings.ToLower(code[bracket:i]); unit != "" && strings.Trim(unit, unit[:1]) == "" && elapsedUnit[unit[0]] != dateNone {
				return elapsedUnit[unit[0]]
			}
		case inBracket:
		case c == '\\' || c == '_' || c == '*':
			i++ // skip next literal char
		default:
			clean.WriteByte(c)
		}
	}
	s := strings.ToLower(clean.String())
	// Only check the first (positive) format section before ';'.
	s, _, _ = strings.Cut(s, ";")
	hasTime := strings.ContainsAny(s, "hs")
	// Without a time, m is a month and not a minute.
	hasDate := strings.ContainsAny(s, "yd") || strings.Contains(s, "m") && !hasTime
	switch {
	case hasDate && hasTime:
		return dateTime
	case hasDate:
		return dateOnly
	case hasTime:
		return timeOnly
	default:
		return dateNone
	}
}

// formatElapsed writes a length of time, given in days, as a spreadsheet shows it.
func formatElapsed(days float64, unit dateKind) string {
	sign := ""
	if days < 0 {
		sign = "-"
	}
	secs := int64(math.Round(math.Abs(days) * 86400))
	switch unit {
	case minutes:
		return fmt.Sprintf("%s%d:%02d", sign, secs/60, secs%60)
	case seconds:
		return fmt.Sprintf("%s%d", sign, secs)
	default:
		return fmt.Sprintf("%s%d:%02d:%02d", sign, secs/3600, secs/60%60, secs%60)
	}
}

func formatExcelDate(serial float64, kind dateKind, date1904 bool) string {
	if kind >= hours && math.Abs(serial) <= 2958465 {
		return formatElapsed(serial, kind)
	}
	if math.IsNaN(serial) || math.IsInf(serial, 0) || serial < 0 || serial > 2958465 {
		return strconv.FormatFloat(serial, 'f', -1, 64)
	}
	days := int(math.Floor(serial))
	frac := serial - float64(days)
	secs := int(math.Round(frac * 86400))
	if secs >= 86400 {
		days++
		secs = 0
	}
	var base time.Time
	if date1904 {
		base = time.Date(1904, 1, 1, 0, 0, 0, 0, time.UTC)
	} else {
		// Excel 1900 date system includes fictitious 1900-02-29 (serial 60).
		if days >= 60 {
			base = time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)
		} else {
			base = time.Date(1899, 12, 31, 0, 0, 0, 0, time.UTC)
		}
	}
	t := base.AddDate(0, 0, days).Add(time.Duration(secs) * time.Second)
	switch kind {
	case dateOnly:
		return t.Format("2006-01-02")
	case timeOnly:
		return t.Format("15:04:05")
	case dateTime:
		if secs == 0 {
			return t.Format("2006-01-02")
		}
		return t.Format("2006-01-02 15:04:05")
	default:
		return strconv.FormatFloat(serial, 'f', -1, 64)
	}
}

func formatXLSXNumber(raw string) string {
	// Clean noisy IEEE-754 float tails like 0.30000000000000004 while preserving integers & exact
	// values. A spreadsheet has 15 digits too.
	if !strings.ContainsAny(raw, ".eE") {
		return raw
	}
	f, err := strconv.ParseFloat(raw, 64)
	if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
		return raw
	}
	return strconv.FormatFloat(f, 'g', 15, 64)
}
