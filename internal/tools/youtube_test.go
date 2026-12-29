package tools

import (
	"encoding/json/v2"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestTheAddressOfAVideo(t *testing.T) {
	for address, want := range map[string]string{
		"https://www.youtube.com/watch?v=arj7oStGLkU":                "https://www.youtube.com/watch?v=arj7oStGLkU",
		"https://youtube.com/watch?list=PL1&v=arj7oStGLkU&t=72s#top": "https://www.youtube.com/watch?v=arj7oStGLkU",
		"http://m.youtube.com/watch?v=arj7oStGLkU&lang=pt-BR":        "https://www.youtube.com/watch?v=arj7oStGLkU&lang=pt-BR",
		"https://youtu.be/arj7oStGLkU?si=abc&t=3":                    "https://www.youtube.com/watch?v=arj7oStGLkU",
		"https://www.youtube.com/shorts/arj7oStGLkU":                 "https://www.youtube.com/watch?v=arj7oStGLkU",
		"https://www.youtube-nocookie.com/embed/arj7oStGLkU?start=1": "https://www.youtube.com/watch?v=arj7oStGLkU",
		"https://www.youtube.com/watch?v=arj7oStGLkU&lang=../../x":   "https://www.youtube.com/watch?v=arj7oStGLkU",

		"https://www.youtube.com/@TED":                 "",
		"https://www.youtube.com/watch?v=short":        "",
		"https://www.youtube.com/playlist?list=PL1":    "",
		"https://youtube.com.evil.example/arj7oStGLkU": "",
		"ftp://youtu.be/arj7oStGLkU":                   "",
	} {
		got := ""
		if v, ok := videoAt(address); ok {
			got = v.address()
		}
		if got != want {
			t.Errorf("%s: %q", address, got)
		}
	}
}

// aVideo is YouTube with one video. Its captions have the language in their address.
func aVideo(t *testing.T, tracks string) (a *WebAccess, asked *[]string) {
	t.Helper()
	a, asked = NewWebAccess(WebConfig{}), new([]string)
	a.pages.Transport = mockTransport(func(r *http.Request) (*http.Response, error) {
		body := `{"events":[{"tStartMs":0,"dDurationMs":90000},
			{"tStartMs":1000,"dDurationMs":7000,"segs":[{"utf8":"I had to"},{"utf8":" pull"}]},{"tStartMs":3000,"segs":[{"utf8":"\n"}]},
			{"tStartMs":4000,"dDurationMs":2500,"segs":[{"utf8":"some strings\n\n \n& more"}]},
			{"tStartMs":3725500,"dDurationMs":1000,"segs":[{"utf8":"The <end>"}]}]}`
		if r.Method == http.MethodPost {
			sent, _ := io.ReadAll(r.Body)
			var in struct {
				Video string `json:"videoId"`
			}
			if err := json.Unmarshal(sent, &in); err != nil || in.Video != "arj7oStGLkU" {
				t.Errorf("%s %v", sent, err)
			}
			body = `{"playabilityStatus":{"status":"OK"},"videoDetails":{"title":"Idioms: 1/2","author":"Ann","shortDescription":"About idioms.","lengthSeconds":"3730"},
				"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[` + tracks + `],"audioTracks":[{"defaultCaptionTrackIndex":1}]}}}`
			if tracks == "gone" {
				body = `{"playabilityStatus":{"status":"ERROR","reason":"This video is unavailable"}}`
			}
			*asked = append(*asked, "video")
		} else {
			*asked = append(*asked, r.URL.Query().Get("lang")+" "+r.URL.Query().Get("fmt"))
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	})
	return a, asked
}

func trackIn(language, kind string) string {
	return `{"baseUrl":"https://www.youtube.com/api/timedtext?v=arj7oStGLkU&fmt=srv3&lang=` + language + kind + `","languageCode":"` + language + `","kind":"` + kind + `"}`
}

func TestReadingAVideo(t *testing.T) {
	german, english, machine, brazil := trackIn("de", ""), trackIn("en", ""), trackIn("en", "asr"), trackIn("pt-BR", "")
	for _, tc := range []struct{ name, tracks, language, want, text string }{
		{"the language of the video, by a person", german + "," + english + "," + machine, "", "en json3", "Language: en. With &lang= behind the address there are also: de. To cite"},
		{"by a machine if nobody else did", german + "," + machine, "", "enasr json3", "Language: en, written by a machine"},
		{"the usual one", german + "," + english, "", "en json3", "Language: en."},
		{"another one", german + "," + english, "de", "de json3", "Language: de."},
		{"a close one", english + "," + brazil, "pt", "pt-BR json3", "Language: pt-BR."},
		{"one that is not there", german + "," + english, "fr", "", "There are: de, en."},
		{"none", "", "", "", "This video has no captions"},
		{"no video", "gone", "", "", "This video is unavailable. Try"},
		{"captions elsewhere", `{"baseUrl":"https://evil.example/","languageCode":"en"}`, "", "", "Source unavailable"},
	} {
		a, asked := aVideo(t, tc.tracks)
		page, err := openPage(t, a, "https://youtu.be/arj7oStGLkU?t=9&lang="+tc.language, 0)
		text, _ := page["text"].(string)
		if err != nil {
			text = err.Error()
		}
		if got := (*asked)[len(*asked)-1]; !strings.Contains(text, tc.text) || got != tc.want && tc.want != "" {
			t.Errorf("%s: asked for %q, %s", tc.name, got, text)
		}
	}
	a, _ := aVideo(t, english)
	page, err := openPage(t, a, "https://youtu.be/arj7oStGLkU", 0)
	const want = "# Idioms: 1/2\n\nA video by Ann, 1:02:10 long.\n\n## Description\n\nAbout idioms.\n\n## Captions\n\nLanguage: en. To cite or link a moment such as 2:19, add &t=139s to the address. download saves them as subtitles if the path ends in .srt or .vtt.\n\n" +
		"[0:01] I had to pull some strings & more\n[1:02:05] The <end>"
	if err != nil || page["text"] != want || page["url"] != "https://www.youtube.com/watch?v=arj7oStGLkU" || page["title"] != "Idioms: 1/2" {
		t.Errorf("%v %v", page, err)
	}
	// The times stand between the words of a quote.
	for quote, there := range map[string]bool{"pull some strings & more The end": true, "pull all strings": false} {
		if got, err := a.Quoted(t.Context(), "https://www.youtube.com/watch?v=arj7oStGLkU&t=4s", quote); err != nil || got.Found != there {
			t.Errorf("%s: %+v %v", quote, got, err)
		}
	}
}

// One request for the video and one for its captions are enough for a whole chat.
func TestWorkingWithAVideo(t *testing.T) {
	a, asked := aVideo(t, trackIn("en", ""))
	s := &saver{}
	c := &Call{Context: t.Context(), Web: a, Files: library{}, Changes: s, Now: time.Now(), Since: time.Now().Add(-time.Hour)}
	if got := grepped(t, c, `{"pattern":"pull \\w+ strings","path":"https://youtu.be/arj7oStGLkU"}`); !strings.Contains(got, ":[0:01] I had to pull some strings") {
		t.Error(got)
	}
	for _, tc := range []struct{ path, want, text string }{
		{"Films/", "Films/Idioms 1 2.md", "[0:01] I had to pull some strings & more\n\n[1:02:05]"},
		{"Films/Idioms.srt", "Films/Idioms.srt", "1\n00:00:01,000 --> 00:00:04,000\nI had to pull\n\n2\n00:00:04,000 --> 00:00:06,500\nsome strings\n& more\n\n3\n01:02:05,500 --> 01:02:06,500\nThe <end>\n\n"},
		{"Idioms.vtt", "assets/Idioms.vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nI had to pull\n\n00:00:04.000 --> 00:00:06.500\nsome strings\n&amp; more\n\n01:02:05.500 --> 01:02:06.500\nThe &lt;end&gt;\n\n"},
	} {
		out, err := download.Run(c, []byte(`{"url":"https://www.youtube.com/watch?v=arj7oStGLkU&t=4s","path":"`+tc.path+`"}`))
		if err != nil || out["path"] != tc.want {
			t.Error(tc.path, out, err)
			continue
		}
		if text := s.last.Text + string(s.last.Data); !strings.Contains(text, tc.text) {
			t.Errorf("%s: %q", tc.path, text)
		}
	}
	if len(*asked) != 2 {
		t.Error(*asked)
	}
	a, _ = aVideo(t, "")
	c.Web = a
	if _, err := c.Download("https://youtu.be/arj7oStGLkU", "Idioms.srt", ""); err == nil || !strings.Contains(err.Error(), "no captions") {
		t.Error(err)
	}
}
