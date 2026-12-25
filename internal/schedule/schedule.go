// Package schedule reads when a scheduled task runs, as an owner writes it in a
// note: "every weekday at 8:00". It knows no dates that happen only once.
package schedule

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Smallest is the shortest time between two runs, in minutes.
const Smallest = 15

const (
	hour    = 60
	fullDay = 24 * hour
)

// Schedule is a set of days and the times on each of them, on the clock of the
// place where Folio runs.
type Schedule struct {
	weekdays [7]bool // from Sunday
	monthly  []int   // days of the month instead. The last one is 31.
	times    []int   // minutes since midnight, in order
	every    int     // minutes between them, if that is how the owner said it
}

var (
	errWhen = errors.New("Folio can't read this schedule. Write for example: every weekday at 8:00, every Monday and Thursday at 9:00, every month on the 1st at 7:30 or every 2 hours.")
	errTime = errors.New("Say at what time, for example: every day at 8:00.")
	errGap  = fmt.Errorf("Leave at least %d minutes between two runs.", Smallest)
	errStep = errors.New("Use 15, 20 or 30 minutes, or 1, 2, 3, 4, 6, 8 or 12 hours.")
)

var (
	interval = regexp.MustCompile(`^(?:every|each) (\d+)? ?(minutes?|mins?|hours?)$`)
	atTime   = regexp.MustCompile(`^(.*?),? ?(?:\bat|@) (.+)$`)
	clock    = regexp.MustCompile(`^(\d{1,2})(?:[:.](\d{2}))? ?(am|pm)?$`)
	monthly  = regexp.MustCompile(`^month(?:ly)?,? (?:on )?(.+)$`)
	monthDay = regexp.MustCompile(`^(?:the |day )?(\d{1,2})(?:st|nd|rd|th)?(?: day)?$`)
	lastDay  = regexp.MustCompile(`^(?:the )?last(?: day)?$`)
	span     = regexp.MustCompile(`^(\pL+) ?(?:-|–|to|through) ?(\pL+)$`)
	between  = regexp.MustCompile(`(?:, ?and |, ?| and | & )`)
)

// Parse reads a schedule. Its errors are for the owner.
func Parse(text string) (Schedule, error) {
	text = strings.TrimSuffix(strings.ToLower(strings.Join(strings.Fields(text), " ")), ".")
	switch text {
	case "":
		return Schedule{}, errWhen
	case "hourly":
		text = "every hour"
	}
	if m := interval.FindStringSubmatch(text); m != nil {
		return steps(m[1], m[2][0] == 'h')
	}
	days, at, timed := text, "", false
	if m := atTime.FindStringSubmatch(text); m != nil {
		days, at, timed = m[1], m[2], true
	}
	var s Schedule
	if err := s.on(days); err != nil {
		return Schedule{}, err
	}
	if !timed {
		return Schedule{}, errTime
	}
	return s, s.at(at)
}

// steps are times with the same distance, from midnight on.
func steps(count string, hours bool) (Schedule, error) {
	n := 1
	if count != "" {
		var err error
		if n, err = strconv.Atoi(count); err != nil || n > hour {
			return Schedule{}, errStep // before it is multiplied, or it could overflow
		}
	}
	around := hour // what the steps have to divide, or they would not be the same
	if hours {
		n *= hour
		around = fullDay
	}
	if n == 0 || around%n != 0 || !hours && n < Smallest || hours && n == fullDay {
		return Schedule{}, errStep
	}
	s := Schedule{weekdays: everyDay, every: n}
	for t := 0; t < fullDay; t += n {
		s.times = append(s.times, t)
	}
	return s, nil
}

var (
	everyDay = [7]bool{true, true, true, true, true, true, true}
	workdays = [7]bool{false, true, true, true, true, true, false}
	weekend  = [7]bool{true, false, false, false, false, false, true}
)

func (s *Schedule) on(days string) error {
	for _, word := range []string{"every ", "each ", "on "} {
		days = strings.TrimPrefix(days, word)
	}
	switch days {
	case "day", "days", "daily":
		s.weekdays = everyDay
		return nil
	case "weekday", "weekdays", "workday", "workdays", "working day", "working days":
		s.weekdays = workdays
		return nil
	case "weekend", "weekends":
		s.weekdays = weekend
		return nil
	}
	if m := monthly.FindStringSubmatch(days); m != nil {
		for _, name := range between.Split(m[1], -1) {
			day := 31
			if !lastDay.MatchString(name) {
				m := monthDay.FindStringSubmatch(name)
				if m == nil {
					return errWhen
				}
				if day, _ = strconv.Atoi(m[1]); day < 1 || day > 31 {
					return errWhen
				}
			}
			s.monthly = append(s.monthly, day)
		}
		slices.Sort(s.monthly)
		s.monthly = slices.Compact(s.monthly)
		return nil
	}
	for _, name := range between.Split(days, -1) {
		from, ok := weekday(name)
		to := from
		if m := span.FindStringSubmatch(name); !ok && m != nil {
			var known bool
			from, ok = weekday(m[1])
			to, known = weekday(m[2])
			ok = ok && known
		}
		if !ok {
			return errWhen
		}
		for d := from; ; d = (d + 1) % 7 {
			s.weekdays[d] = true
			if d == to {
				break
			}
		}
	}
	return nil
}

// weekday knows full names, their plurals and the usual short forms.
func weekday(name string) (time.Weekday, bool) {
	name = strings.TrimSuffix(name, "s")
	for d := time.Sunday; d <= time.Saturday; d++ {
		if len(name) >= 3 && strings.HasPrefix(strings.ToLower(d.String()), name) {
			return d, true
		}
	}
	return 0, false
}

func (s *Schedule) at(times string) error {
	for _, name := range between.Split(times, -1) {
		t, ok := minutes(strings.TrimPrefix(name, "at "))
		if !ok {
			return errTime
		}
		s.times = append(s.times, t)
	}
	slices.Sort(s.times)
	s.times = slices.Compact(s.times)
	for i, t := range s.times {
		next := s.times[(i+1)%len(s.times)]
		if gap := (next - t + fullDay) % fullDay; gap != 0 && gap < Smallest {
			return errGap
		}
	}
	return nil
}

func minutes(name string) (int, bool) {
	switch name {
	case "noon":
		return 12 * hour, true
	case "midnight":
		return 0, true
	}
	m := clock.FindStringSubmatch(name)
	if m == nil {
		return 0, false
	}
	h, _ := strconv.Atoi(m[1])
	minute := 0
	if m[2] != "" {
		minute, _ = strconv.Atoi(m[2])
	}
	if m[3] != "" {
		if h < 1 || h > 12 {
			return 0, false
		}
		h %= 12
		if m[3] == "pm" {
			h += 12
		}
	}
	return h*hour + minute, h < 24 && minute < 60
}

// Next is the first time after another one, in the zone of that one.
//
// A time that the clock skips in spring comes as much later as the clock moved,
// and one that it shows twice in autumn counts once.
func (s Schedule) Next(after time.Time) time.Time {
	if len(s.times) == 0 {
		return time.Time{}
	}
	year, month, day := after.Date()
	// No schedule has a longer pause than from one month to the next.
	for i := range 64 {
		// At noon, because there is a noon on every day.
		date := time.Date(year, month, day+i, 12, 0, 0, 0, after.Location())
		if !s.has(date) {
			continue
		}
		// The earliest one, which need not be the first in the list: a time that
		// the clock skips comes after later ones of that day.
		var first time.Time
		for _, t := range s.times {
			if at := clockTime(date, t); at.After(after) && (first.IsZero() || at.Before(first)) {
				first = at
			}
		}
		if !first.IsZero() {
			return first
		}
	}
	return time.Time{}
}

func (s Schedule) has(date time.Time) bool {
	if len(s.monthly) == 0 {
		return s.weekdays[date.Weekday()]
	}
	// A short month has its last day for all that it lacks.
	last := time.Date(date.Year(), date.Month()+1, 0, 12, 0, 0, 0, time.UTC).Day()
	return slices.ContainsFunc(s.monthly, func(day int) bool { return min(day, last) == date.Day() })
}

// clockTime is when the clock shows a time on a day.
func clockTime(date time.Time, minutes int) time.Time {
	year, month, day := date.Date()
	at := time.Date(year, month, day, minutes/hour, minutes%hour, 0, 0, date.Location())
	if at.Hour()*hour+at.Minute() == minutes {
		return at
	}
	// The clock skips it. Go may count with the zone before or after that.
	_, before := at.Add(-12 * time.Hour).Zone()
	return time.Date(year, month, day, minutes/hour, minutes%hour, 0, 0, time.UTC).
		Add(-time.Duration(before) * time.Second).In(date.Location())
}

// String is the schedule in the words of the app, always the same for the same
// times. web/src/tasks/schedule.ts reads it.
func (s Schedule) String() string {
	switch {
	case len(s.times) == 0:
		return ""
	case s.every == hour:
		return "Every hour"
	case s.every > hour:
		return fmt.Sprintf("Every %d hours", s.every/hour)
	case s.every > 0:
		return fmt.Sprintf("Every %d minutes", s.every)
	}
	var times []string
	for _, t := range s.times {
		times = append(times, fmt.Sprintf("%d:%02d", t/hour, t%hour))
	}
	return "Every " + s.days() + " at " + and(times)
}

func (s Schedule) days() string {
	var names []string
	for _, day := range s.monthly {
		if day == 31 {
			names = append(names, "last day")
		} else {
			names = append(names, ordinal(day))
		}
	}
	if names != nil {
		return "month on the " + and(names)
	}
	switch s.weekdays {
	case everyDay:
		return "day"
	case workdays:
		return "weekday"
	}
	// The week starts on Monday, as in the dialog of the app.
	for i := range 7 {
		if d := time.Weekday((i + 1) % 7); s.weekdays[d] {
			names = append(names, d.String())
		}
	}
	return and(names)
}

func ordinal(n int) string {
	suffix := "th"
	if n/10 != 1 && n%10 >= 1 && n%10 <= 3 {
		suffix = []string{"st", "nd", "rd"}[n%10-1]
	}
	return strconv.Itoa(n) + suffix
}

func and(names []string) string {
	last := len(names) - 1
	if last < 1 {
		return strings.Join(names, "")
	}
	return strings.Join(names[:last], ", ") + " and " + names[last]
}
