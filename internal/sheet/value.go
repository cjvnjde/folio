package sheet

import (
	"encoding/json/v2"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// What is in a cell, between the file and the engine: see web/src/editor/sheet/values.ts.

const (
	daySeconds = 24 * 60 * 60
	// Spreadsheets count a day before the first of March 1900 that never was.
	earliest = 61
	// The last day of the year 9999.
	latest = 2_958_465
	// A number with so many days is a date, and no length of time, also where only the time shows.
	longest = 10_000
)

var start = time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)

var (
	quoted  = regexp.MustCompile(`(?i)"[^"]*"|\\.|\[[^\]]*\]|general`)
	elapsed = regexp.MustCompile(`^\[(h+|m+|s+)\]$`)
	clock   = regexp.MustCompile(`[hs]+[^a-z]*m+|m+[^a-z]*s+|[ap]m?/[ap]m?`)
	moment  = regexp.MustCompile(`^(?:(\d{4}-\d{2}-\d{2})( )?)?([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$|^(\d{4}-\d{2}-\d{2})$`)
)

// letters are those of a format that stand for a part of a date or a time.
func letters(format string) string {
	return quoted.ReplaceAllStringFunc(strings.ToLower(format), func(part string) string {
		if elapsed.MatchString(part) {
			return part
		}
		return ""
	})
}

// isDateFormat tells whether numbers show as dates or times with a format.
func isDateFormat(format string) bool { return strings.ContainsAny(letters(format), "dymhs") }

// showsDay tells whether the day is a part of them. Months and minutes have the same letter.
func showsDay(format string) bool {
	return strings.ContainsAny(clock.ReplaceAllString(letters(format), ""), "dym")
}

// momentOf returns the number of a date or a time in the file, which has them as people
// write them, and its format.
func momentOf(text string) (number float64, format string, ok bool) {
	found := moment.FindStringSubmatch(text)
	if found == nil || found[1] != "" && found[2] == "" {
		return 0, "", false
	}
	if date := found[1] + found[6]; date != "" {
		day, err := time.Parse(time.DateOnly, date)
		if err != nil {
			return 0, "", false
		}
		if number = float64(day.Unix()-start.Unix()) / daySeconds; number < earliest {
			return 0, "", false
		}
		format = "yyyy-mm-dd"
	}
	if found[3] != "" {
		seconds := 0
		for _, part := range found[3:6] {
			n, _ := strconv.Atoi(part)
			seconds = seconds*60 + n
		}
		number += float64(seconds) / daySeconds
		if format != "" {
			format += " "
		}
		if format += "hh:mm"; found[5] != "" {
			format += ":ss"
		}
	}
	return number, format, true
}

// numberValue is how a number is written in the file. One that shows as a date or a time is
// one there too.
func numberValue(number float64, format string) any {
	if !isDateFormat(format) {
		return number
	}
	day := math.Floor(number + 1e-9)
	seconds := math.Round((number - day) * daySeconds)
	hasDay := showsDay(format) || day >= longest
	if hasDay && (day < earliest || number >= latest+1) || !hasDay && day != 0 {
		return number
	}
	// Anything between two seconds has no other way to write it.
	if math.Abs(day+seconds/daySeconds-number) > 1e-9 || seconds == daySeconds {
		return number
	}
	shape := ""
	if hasDay {
		shape = time.DateOnly
	}
	if seconds != 0 || !hasDay {
		if shape != "" {
			shape += " "
		}
		if shape += "15:04"; int(seconds)%60 != 0 {
			shape += ":05"
		}
	}
	return start.AddDate(0, 0, int(day)).Add(time.Duration(seconds) * time.Second).Format(shape)
}

// typed is what to type for a value, in English.
func typed(value any) string {
	switch value := value.(type) {
	case string:
		return value
	case bool:
		return strings.ToUpper(strconv.FormatBool(value))
	}
	text, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return string(text)
}
