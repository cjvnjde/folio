package schedule

import (
	"strings"
	"testing"
	"time"
	_ "time/tzdata"
)

func TestParse(t *testing.T) {
	for text, want := range map[string]string{
		"every day at 8:00":                       "Every day at 8:00",
		"daily at 8":                              "Every day at 8:00",
		"Every weekday at 8am":                    "Every weekday at 8:00",
		"weekdays at 08:00 and 17:30":             "Every weekday at 8:00 and 17:30",
		"  every  Monday at 9.15. ":               "Every Monday at 9:15",
		"Thursdays, Mon and wed at 9:00":          "Every Monday, Wednesday and Thursday at 9:00",
		"every Tues at noon":                      "Every Tuesday at 12:00",
		"every weekend at 12 am":                  "Every Saturday and Sunday at 0:00",
		"Mon-Fri at 12pm":                         "Every weekday at 12:00",
		"Friday to Monday at midnight":            "Every Monday, Friday, Saturday and Sunday at 0:00",
		"every month on the 1st at 7:30":          "Every month on the 1st at 7:30",
		"monthly on the 15th, 2nd and 11 at 7:30": "Every month on the 2nd, 11th and 15th at 7:30",
		"every month on the last day at 18:00":    "Every month on the last day at 18:00",
		"every month on day 31 at 18:00":          "Every month on the last day at 18:00",
		"every hour":                              "Every hour",
		"hourly":                                  "Every hour",
		"every 6 hours":                           "Every 6 hours",
		"every 30 minutes":                        "Every 30 minutes",
		"every 1 hour":                            "Every hour",
	} {
		s, err := Parse(text)
		if err != nil || s.String() != want {
			t.Errorf("%q: got %q, %v, wanted %q", text, s, err, want)
			continue
		}
		if again, err := Parse(s.String()); err != nil || again.String() != want {
			t.Errorf("%q does not read its own words: %q, %v", text, again, err)
		}
	}
}

func TestParseRefuses(t *testing.T) {
	for text, reason := range map[string]string{
		"":                              "can't read",
		"sometimes":                     "can't read",
		"every full moon at 8:00":       "can't read",
		"every month on the 32nd at 8":  "can't read",
		"0 8 * * 1-5":                   "can't read",
		"every day":                     "at what time",
		"every day at 25:00":            "at what time",
		"every day at 8:75":             "at what time",
		"every day at 13 pm":            "at what time",
		"every day at 8:00 and 8:05":    "at least 15 minutes",
		"every day at 23:55 and 0:00":   "at least 15 minutes",
		"every 5 minutes":               "15, 20 or 30",
		"every 0 minutes":               "15, 20 or 30",
		"every 45 minutes":              "15, 20 or 30",
		"every 5 hours":                 "15, 20 or 30",
		"every 24 hours":                "15, 20 or 30",
		"every 99999999999999999 hours": "15, 20 or 30",
		// Too big for a number, and one that turns negative as minutes.
		"every 99999999999999999999 hours":   "15, 20 or 30",
		"every 99999999999999999999 minutes": "15, 20 or 30",
		"every 307445734561825860 hours":     "15, 20 or 30",
	} {
		if s, err := Parse(text); err == nil || !strings.Contains(err.Error(), reason) {
			t.Errorf("%q: got %q, %v", text, s, err)
		}
	}
}

func TestNext(t *testing.T) {
	berlin, err := time.LoadLocation("Europe/Berlin")
	if err != nil {
		t.Fatal(err)
	}
	const layout = "Mon 2006-01-02 15:04 MST"
	for _, tc := range []struct {
		schedule, after string
		want            []string
	}{
		{"every weekday at 8:00", "2026-12-24 08:00", []string{"Fri 2026-12-25 08:00 CET", "Mon 2026-12-28 08:00 CET"}},
		{"every day at 8:00 and 17:30", "2026-12-24 07:59", []string{"Thu 2026-12-24 08:00 CET", "Thu 2026-12-24 17:30 CET", "Fri 2026-12-25 08:00 CET"}},
		{"every month on the 31st at 9:00", "2026-01-31 09:00", []string{"Sat 2026-02-28 09:00 CET", "Tue 2026-03-31 09:00 CEST", "Thu 2026-04-30 09:00 CEST"}},
		{"every 6 hours", "2026-12-24 23:00", []string{"Fri 2026-12-25 00:00 CET", "Fri 2026-12-25 06:00 CET"}},
		// Eight in the morning stays eight in the morning.
		{"every day at 8:00", "2026-03-28 08:00", []string{"Sun 2026-03-29 08:00 CEST", "Mon 2026-03-30 08:00 CEST"}},
		// In spring there is no 2:30, and in autumn there are two.
		{"every day at 2:30", "2026-03-28 02:30", []string{"Sun 2026-03-29 03:30 CEST", "Mon 2026-03-30 02:30 CEST"}},
		{"every day at 2:30", "2026-10-24 02:30", []string{"Sun 2026-10-25 02:30 CET", "Mon 2026-10-26 02:30 CET"}},
		{"every hour", "2026-03-29 01:00", []string{"Sun 2026-03-29 03:00 CEST", "Sun 2026-03-29 04:00 CEST"}},
		// A skipped time comes after a later one of that day and does not hide it.
		// Two that fall together count once.
		{"every day at 2:30 and 3:00", "2026-03-28 03:00", []string{"Sun 2026-03-29 03:00 CEST", "Sun 2026-03-29 03:30 CEST", "Mon 2026-03-30 02:30 CEST"}},
		{"every day at 2:00 and 3:00", "2026-03-28 03:00", []string{"Sun 2026-03-29 03:00 CEST", "Mon 2026-03-30 02:00 CEST"}},
	} {
		s, err := Parse(tc.schedule)
		if err != nil {
			t.Fatal(tc.schedule, err)
		}
		at, err := time.ParseInLocation("2006-01-02 15:04", tc.after, berlin)
		if err != nil {
			t.Fatal(err)
		}
		for _, want := range tc.want {
			if at = s.Next(at); at.Format(layout) != want {
				t.Errorf("%s after %s: got %s, wanted %s", tc.schedule, tc.after, at.Format(layout), want)
			}
		}
	}
	if next := (Schedule{}).Next(time.Now()); !next.IsZero() {
		t.Error("nothing to run, but next is", next)
	}
}
