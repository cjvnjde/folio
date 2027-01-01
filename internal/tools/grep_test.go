package tools

import (
	"encoding/json/v2"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"folio/internal/offset"
	"folio/internal/pdf/pdftest"
	"folio/internal/vault"
)

// library is a vault with some files, each with its path as the ID.
type library struct {
	Files
	texts map[string]string
}

func (f library) Tree() (entries []vault.Entry, cursor int64) {
	folders := map[string]bool{}
	for _, name := range slices.Sorted(maps.Keys(f.texts)) {
		if folder, _, ok := strings.Cut(name, "/"); ok && !folders[folder] {
			folders[folder] = true
			entries = append(entries, vault.Entry{ID: folder, Path: folder, Kind: vault.KindFolder})
		}
		e, _ := f.Lookup(name)
		entries = append(entries, e)
	}
	return entries, 1
}

func (f library) Lookup(id string) (vault.Entry, bool) {
	text, ok := f.texts[id]
	return vault.Entry{ID: id, Path: id, Kind: vault.FileKind(id), Size: int64(len(text)), Hash: digest(text)}, ok
}

func (f library) Read(id string) (vault.Document, error) {
	e, ok := f.Lookup(id)
	if !ok {
		return vault.Document{}, vault.ErrNotFound
	}
	return vault.Document{Entry: e, Text: f.texts[id]}, nil
}

type fileText struct{ *strings.Reader }

func (fileText) Close() error { return nil }

func (f library) Asset(id string) (vault.Content, vault.Entry, error) {
	e, ok := f.Lookup(id)
	if !ok {
		return nil, e, vault.ErrNotFound
	}
	return fileText{strings.NewReader(f.texts[id])}, e, nil
}

func grepped(t *testing.T, c *Call, args string) string {
	t.Helper()
	c.Context = t.Context()
	out, err := grep.Run(c, []byte(args))
	if err != nil {
		p, ok := AsProblem(err)
		if !ok {
			t.Fatal(args, err)
		}
		out = p.Fields()
	}
	data, err := json.Marshal(out, json.Deterministic(true))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

const subtitles = "1\r\n00:00:01,000 --> 00:00:03,000\r\nI had to pull some strings\r\nto get you in here.\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nHe PULLED strings again.\r\n"

func TestGrepAnswersAsRipgrepDoes(t *testing.T) {
	c := &Call{PDFs: pdftest.Reader(), Files: library{texts: map[string]string{
		"Films/Alien.srt":  subtitles,
		"Films/Notes.md":   "\U0001f680 Idioms\n\npull strings: use your influence\n",
		"Films/script.pdf": string(pdftest.File("Script", "Nothing here.", "She can pull strings for you.")),
		"Films/still.png":  "\x89PNG pull",
		"Diary.md":         "Die U\u0308bung war gut.\nD\u00fcrfen wir?\n",
		"data/list.CSV":    "a,b\nstrings,1\n",
	}}}
	for _, tc := range []struct{ args, want string }{
		// A file, with the place for the tool that reads it.
		{`"pattern":"pull","path":"Films/Alien.srt"`, `{"files":[{"matches":[{"offset":43,"text":"3:I had to pull some strings"}],"path":"Films/Alien.srt"}]}`},
		{`"pattern":"pull","path":"Films/Notes.md"`, `{"files":[{"matches":[{"from":11,"text":"3:pull strings: use your influence"}],"path":"Films/Notes.md"}]}`},
		{`"pattern":"pull strings","path":"Films/script.pdf"`, `{"files":[{"matches":[{"page":2,"text":"2:She can pull strings for you."}],"path":"Films/script.pdf"}]}`},
		// A folder, and all.
		{`"pattern":"strings","path":"Films/","flags":"-l"`, `{"files":[{"path":"Films/Alien.srt"},{"path":"Films/Notes.md"}],"filesSearched":2,"pdfsNotSearched":1}`},
		{`"pattern":"strings","flags":"-c"`, `{"files":[{"count":2,"path":"Films/Alien.srt"},{"count":1,"path":"Films/Notes.md"},{"count":1,"path":"data/list.CSV"}],"filesSearched":4,"pdfsNotSearched":1}`},
		{`"pattern":"strings","flags":"-l -g '*.{csv,pdf}'"`, `{"files":[{"path":"Films/script.pdf"},{"path":"data/list.CSV"}],"filesSearched":2}`},
		{`"pattern":"strings","flags":"-l -g '!Films/**'"`, `{"files":[{"path":"data/list.CSV"}],"filesSearched":2}`},
		{`"pattern":"strings","path":"Films","flags":"-l -t srt"`, `{"files":[{"path":"Films/Alien.srt"}],"filesSearched":1}`},
		// A folder that is left out goes with all in it, also deeper down. The one that is searched stays.
		{`"pattern":"strings","flags":"-l -g '!films'"`, `{"files":[{"path":"data/list.CSV"}],"filesSearched":2}`},
		{`"pattern":"strings","flags":"-l -g '!Films/'"`, `{"files":[{"path":"data/list.CSV"}],"filesSearched":2}`},
		{`"pattern":"strings","flags":"-l --exclude /Films"`, `{"files":[{"path":"data/list.CSV"}],"filesSearched":2}`},
		{`"pattern":"strings","path":"Films","flags":"-l -g '!Films'"`, `{"files":[{"path":"Films/Alien.srt"},{"path":"Films/Notes.md"}],"filesSearched":2,"pdfsNotSearched":1}`},
		{`"pattern":"strings","flags":"-l -g '!Alien*' -t srt -t markdown"`, `{"files":[{"path":"Films/Notes.md"}],"filesSearched":2}`},
		// Lines around a match. Those that touch are one block.
		{`"pattern":"pull","path":"Films/Alien.srt","flags":"-B1 -A 1"`, `[{"offset":43,"text":"2-00:00:01,000 --> 00:00:03,000\n3:I had to pull some strings\n4-to get you in here."}]`},
		{`"pattern":"pull","path":"Films/Alien.srt","flags":"-i -C2"`, `"text":"1-1\n2-00:00:01,000 --> 00:00:03,000\n3:I had to pull some strings\n4-to get you in here.\n5-\n6-2\n7-00:00:04,000 --> 00:00:05,000\n8:He PULLED strings again."}]`},
		{`"pattern":"PULL","path":"Films/Alien.srt","flags":"i -A 1 -m1"`, `"text":"3:I had to pull some strings\n4-to get you in here."`},
		// Patterns.
		{`"pattern":"\\bpull(ed)?\\b (?=str)","path":"Films/Alien.srt","flags":"-io"`, `[{"offset":122,"text":"8:PULLED "}]`},
		{`"pattern":"pull","path":"Films/Alien.srt","flags":"-iw --count-matches"`, `{"count":1,"path"`},
		{`"pattern":"strings\nto get","path":"Films/Alien.srt","flags":"-U"`, `[{"offset":53,"text":"3:I had to pull some strings\n4:to get you in here."}]`},
		{`"pattern":"^\\D*$","path":"Films/Alien.srt","flags":"-v -m 2"`, `[{"offset":0,"text":"1:1"},{"offset":3,"text":"2:00:00:01,000 --> 00:00:03,000"}]`},
		{`"pattern":"some strings)","path":"Films/Alien.srt","flags":"-F"`, `{"files":[]}`},
		{`"pattern":"i had","path":"Films/Alien.srt","flags":"-S"`, `"text":"3:I had to pull`},
		{`"pattern":"i Had","path":"Films/Alien.srt","flags":"--smart-case"`, `{"files":[]}`},
		{`"pattern":"(?P<n>[[:digit:]])\\k<n>:","path":"Films/Alien.srt","flags":"-m1"`, `"text":"2:00:`},
		// A letter with a separate mark is a letter.
		{`"pattern":"\\b\u00fcbung\\b","path":"Diary.md","flags":"-i"`, `[{"from":4,"text":"1:Die U\u0308bung war gut."}]`},
		{`"pattern":"D\\w+n","path":"Diary.md","flags":"-o"`, `[{"from":20,"text":"2:D\u00fcrfen"}]`},
		// Mistakes.
		{`"pattern":"(","path":"Diary.md"`, `Use -F for plain text`},
		{`"pattern":"a","flags":"-z"`, `Use those in the description`},
		{`"pattern":"a","flags":"Diary.md"`, `the file, folder or address into path`},
		{`"pattern":"a","flags":"-g '*.md"`, `Close the quotes`},
		{`"pattern":"a","flags":"-C 1000"`, `up to 100 lines`},
		{`"pattern":""`, `1 to 1024 bytes`},
		{`"pattern":"a","path":"Gone.md"`, `"code":"not_found"`},
		{`"pattern":"a","path":"Films/still.png"`, `"code":"unsupported"`},
		{`"pattern":"a","path":"https://a.example/"`, `"requiredScope":"web"`},
	} {
		if got := grepped(t, c, `{`+tc.args+`}`); !strings.Contains(got, strings.NewReplacer(`\u0308`, "\u0308", `\u00fc`, "\u00fc").Replace(tc.want)) {
			t.Errorf("%s\ngot  %s\nwant %s", tc.args, got, tc.want)
		}
	}
}

func TestGrepInParts(t *testing.T) {
	var lines []string
	for i := range 120 {
		lines = append(lines, fmt.Sprintf("line %d", i+1))
	}
	c := &Call{Files: library{texts: map[string]string{"A.md": strings.Join(lines[:70], "\n"), "B.md": strings.Join(lines[70:], "\n")}}}
	var seen []string
	for at, calls := 0, 0; calls < 9; calls++ {
		var out struct {
			Files []struct {
				Matches []struct{ Text string } `json:"matches"`
			} `json:"files"`
			Next int `json:"nextOffset"`
		}
		if err := json.Unmarshal([]byte(grepped(t, c, fmt.Sprintf(`{"pattern":"line","offset":%d}`, at))), &out, json.MatchCaseInsensitiveNames(true)); err != nil {
			t.Fatal(err)
		}
		for _, file := range out.Files {
			for _, m := range file.Matches {
				_, text, _ := strings.Cut(m.Text, ":")
				seen = append(seen, text)
			}
		}
		if at = out.Next; at == 0 {
			break
		}
	}
	if !slices.Equal(seen, lines) {
		t.Error(seen)
	}
	// An answer has no more text than the caller can take, but always something.
	c.Limits.Text = 30
	if got := grepped(t, c, `{"pattern":"line [1-9]$"}`); strings.Count(got, `"text"`) != 3 || !strings.Contains(got, `"nextOffset":3`) {
		t.Error(got)
	}
	c.Limits.Text = 3
	if got := grepped(t, c, `{"pattern":"line [1-9]$"}`); strings.Count(got, `"text"`) != 1 {
		t.Error(got)
	}
}

// Lines that touch are one block, but never so long that it has to leave out matches. What is a
// block may not depend on the part either, or the next part would skip some.
func TestGrepGivesAllMatchesWithTheirLines(t *testing.T) {
	long, filler := strings.Repeat("words ", 15), strings.Repeat("needle and "+strings.Repeat("hay ", 30), 12)
	for name, lines := range map[string][]string{
		"one on each line":    slices.Repeat([]string{"needle " + long}, 300),
		"one on a third":      slices.Repeat([]string{"needle " + long, long, long}, 200),
		"many on a long line": slices.Repeat([]string{filler}, 40),
		"dense, then short":   slices.Concat(slices.Repeat([]string{"needle " + long}, 79), []string{"", "", ""}, slices.Repeat([]string{"needle"}, 900), []string{"", "", ""}, slices.Repeat([]string{"needle", "", "", ""}, 5)),
	} {
		t.Run(name, func(t *testing.T) {
			c := &Call{Files: library{texts: map[string]string{"A.md": strings.Join(lines, "\n")}}}
			var want, got []int
			for i, line := range lines {
				if strings.Contains(line, "needle") {
					want = append(want, i+1)
				}
			}
			for at, calls := 0, 0; calls < 20; calls++ {
				var out struct {
					Files []struct {
						Matches []struct {
							Text string `json:"text"`
						} `json:"matches"`
					} `json:"files"`
					Next int `json:"nextOffset"`
				}
				if err := json.Unmarshal([]byte(grepped(t, c, fmt.Sprintf(`{"pattern":"needle","flags":"-C 1","offset":%d}`, at))), &out); err != nil {
					t.Fatal(err)
				}
				for _, file := range out.Files {
					for _, m := range file.Matches {
						for line := range strings.Lines(m.Text) {
							if number, _, ok := strings.Cut(line, ":"); ok {
								n, err := strconv.Atoi(number)
								if err != nil {
									t.Fatal(line)
								}
								got = append(got, n)
							}
						}
					}
				}
				if at = out.Next; at == 0 {
					break
				}
			}
			if !slices.Equal(got, want) {
				t.Errorf("%d of %d matches", len(got), len(want))
			}
		})
	}
}

// A paragraph is one line, and can be longer than what a model wants to read.
func TestGrepInALongLine(t *testing.T) {
	filler := strings.Repeat("\u00e4 word ", 200)
	text := filler + "first needle here " + filler + "second needle there " + filler
	c := &Call{Files: library{texts: map[string]string{"Long.md": text, "Many.md": strings.Repeat("needle and "+strings.Repeat("hay ", 100), 50)}}}
	got := grepped(t, c, `{"pattern":"needle","path":"Long.md"}`)
	if len(got) > 1200 || !strings.Contains(got, "first needle here") || !strings.Contains(got, "second needle there") || strings.Count(got, " … ") != 1 || strings.Contains(got, "\ufffd") {
		t.Error(got)
	}
	if at := offset.UTF16(filler + "first "); !strings.Contains(got, fmt.Sprintf(`"from":%d,`, at)) {
		t.Error(at, got)
	}
	if got := grepped(t, c, `{"pattern":"needle","path":"Many.md"}`); len(got) > 2500 || !strings.Contains(got, "more matches in this line)") {
		t.Error(len(got), got)
	}
	if got := grepped(t, c, `{"pattern":".*","path":"Long.md"}`); len(got) > 1000 {
		t.Error(len(got))
	}
}

func TestGrepStopsAPatternThatNeverEnds(t *testing.T) {
	t.Parallel()
	c := &Call{Files: library{texts: map[string]string{"A.md": strings.Repeat("a", 60) + "!"}}}
	if got := grepped(t, c, `{"pattern":"(a+)+(a+)+$"}`); !strings.Contains(got, `"code":"too_slow"`) {
		t.Error(got)
	}
}

// The page is loaded once, however often a model looks into it.
func TestGrepOnAPageOfTheWeb(t *testing.T) {
	loaded := 0
	a := NewWebAccess(WebConfig{PDFs: pdftest.Reader()})
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		loaded++
		if strings.HasSuffix(r.URL.Path, ".pdf") {
			return htmlPage(r, string(pdftest.File("Paper", "One.", "Two sensors."))), nil
		}
		return htmlPage(r, "<title>Quotes</title><p>I had to pull some strings.<p>"+strings.Repeat("Other words. ", 40)), nil
	})
	c := &Call{Web: a, Since: time.Now().Add(-time.Hour), Files: library{}}
	for range 2 {
		if got := grepped(t, c, `{"pattern":"pull \\w+ strings","path":"https://a.example/quotes#top"}`); got != `{"files":[{"matches":[{"offset":9,"text":"1:I had to pull some strings."}],"title":"Quotes","url":"https://a.example/quotes#top"}]}` {
			t.Error(got)
		}
	}
	if got := grepped(t, c, `{"pattern":"sensors","path":"https://a.example/a.pdf"}`); !strings.Contains(got, `[{"page":2,"text":"2:Two sensors."}]`) {
		t.Error(got)
	}
	if loaded != 2 {
		t.Error("loaded", loaded)
	}
}
