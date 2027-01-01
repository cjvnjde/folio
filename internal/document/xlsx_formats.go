package document

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"
)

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

func parseXLSXDateStyles(z *safeZip, stylesPath string) ([]dateKind, error) {
	data, err := z.read(stylesPath)
	if errors.Is(err, errMissingEntry) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	customFmts := make(map[int]string)
	var cellXfs []dateKind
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
					customFmts[id] = xmlAttr(v, "formatCode")
				}
			case "cellXfs":
				inCellXfs = true
			case "xf":
				if inCellXfs {
					id, _ := strconv.Atoi(xmlAttr(v, "numFmtId"))
					cellXfs = append(cellXfs, classifyNumFmt(id, customFmts[id]))
				}
			}
		case xml.EndElement:
			if v.Name.Local == "cellXfs" {
				inCellXfs = false
			}
		}
	}
}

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
