package templates

import (
	"fmt"
	"regexp"
	"strconv"
	"time"
)

// The formats of Day.js with the plugins that web/src/vault/templates.ts loads.
var dateToken = regexp.MustCompile(`\[[^\]]+\]|YYYY|YY|M{1,4}|Do|D{1,2}|d{1,4}|H{1,2}|h{1,2}|k{1,2}|m{1,2}|SSS|s{1,2}|a|A|ZZ?|z{3}|z|X|x|Q|wo|ww?|WW?|gggg|GGGG`)

func format(t time.Time, layout string) string {
	return dateToken.ReplaceAllStringFunc(layout, func(token string) string {
		number := func(n int) string {
			if len(token) == 2 {
				return fmt.Sprintf("%02d", n)
			}
			return strconv.Itoa(n)
		}
		_, isoWeek := t.ISOWeek()
		switch token {
		case "YYYY":
			return fmt.Sprintf("%04d", t.Year())
		case "YY":
			return number(t.Year() % 100)
		case "M", "MM":
			return number(int(t.Month()))
		case "MMM":
			return t.Month().String()[:3]
		case "MMMM":
			return t.Month().String()
		case "D", "DD":
			return number(t.Day())
		case "Do":
			return ordinal(t.Day())
		case "d":
			return strconv.Itoa(int(t.Weekday()))
		case "dd":
			return t.Weekday().String()[:2]
		case "ddd":
			return t.Weekday().String()[:3]
		case "dddd":
			return t.Weekday().String()
		case "H", "HH":
			return number(t.Hour())
		case "h", "hh":
			return number((t.Hour()+11)%12 + 1)
		case "k", "kk":
			return number((t.Hour()+23)%24 + 1)
		case "m", "mm":
			return number(t.Minute())
		case "s", "ss":
			return number(t.Second())
		case "SSS":
			return fmt.Sprintf("%03d", t.Nanosecond()/1e6)
		case "a":
			return t.Format("pm")
		case "A":
			return t.Format("PM")
		case "Z":
			return t.Format("-07:00")
		case "ZZ":
			return t.Format("-0700")
		case "z", "zzz":
			return zone(t)
		case "X":
			return strconv.FormatInt(t.Unix(), 10)
		case "x":
			return strconv.FormatInt(t.UnixMilli(), 10)
		case "Q":
			return strconv.Itoa((int(t.Month()) + 2) / 3)
		case "w", "ww":
			_, week := sundayWeek(t)
			return number(week)
		case "wo":
			_, week := sundayWeek(t)
			return ordinal(week)
		case "W", "WW":
			return number(isoWeek)
		case "gggg":
			year, _ := sundayWeek(t)
			return strconv.Itoa(year)
		case "GGGG":
			year, _ := t.ISOWeek()
			return strconv.Itoa(year)
		}
		return token[1 : len(token)-1]
	})
}

func ordinal(n int) string {
	suffix := "th"
	if n%100/10 != 1 {
		switch n % 10 {
		case 1:
			suffix = "st"
		case 2:
			suffix = "nd"
		case 3:
			suffix = "rd"
		}
	}
	return strconv.Itoa(n) + suffix
}

// Weeks that start on Sunday; the one with 1 January is the first.
func sundayWeek(t time.Time) (year, week int) {
	saturday := t.AddDate(0, 0, 6-int(t.Weekday()))
	return saturday.Year(), (saturday.YearDay()-1)/7 + 1
}

func zone(t time.Time) string {
	_, offset := t.Zone()
	if offset == 0 {
		return "UTC"
	}
	name := fmt.Sprintf("GMT%+d", offset/3600)
	if minutes := max(offset, -offset) / 60 % 60; minutes > 0 {
		name += fmt.Sprintf(":%02d", minutes)
	}
	return name
}
