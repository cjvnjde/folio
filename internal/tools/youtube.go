package tools

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json/v2"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"folio/internal/offset"
)

// A page of YouTube has its text only with JavaScript, and the captions not even then. The
// interface that its own apps use has them, for everybody and without a key. It is not
// documented and there is no other: the official one gives captions only to the owner of a
// video. So this can stop working at any time.

const youTube = "https://www.youtube.com"

// The interface answers only to its own apps, and not to old versions of them. When none
// works any more, yt-dlp knows newer ones: INNERTUBE_CLIENTS in extractor/youtube/_base.py.
var youTubeApps = []struct{ name, version string }{{"ANDROID", "20.10.38"}, {"IOS", "20.10.4"}}

// A video with the language of its captions, if the address asks for one.
type video struct{ id, language string }

var (
	videoID  = regexp.MustCompile(`^[\w-]{11}$`)
	language = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$`)
)

// videoAt finds the video for any address of it.
func videoAt(address string) (video, bool) {
	at, err := url.Parse(strings.TrimSpace(address))
	if err != nil || !webURL(at) {
		return video{}, false
	}
	folder, id, _ := strings.Cut(strings.Trim(at.Path, "/"), "/")
	switch strings.TrimPrefix(strings.ToLower(at.Hostname()), "www.") {
	case "youtu.be":
		id = folder
	case "youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com":
		if folder == "watch" {
			id = at.Query().Get("v")
		} else if !slices.Contains([]string{"shorts", "embed", "live", "v"}, folder) {
			return video{}, false
		}
	default:
		return video{}, false
	}
	if !videoID.MatchString(id) {
		return video{}, false
	}
	out := video{id: id}
	if asked := at.Query().Get("lang"); language.MatchString(asked) {
		out.language = asked
	}
	return out, true
}

// address is the same for all addresses of a video, also for those of a moment in it.
func (v video) address() string {
	out := youTube + "/watch?v=" + v.id
	if v.language != "" {
		out += "&lang=" + v.language
	}
	return out
}

// A caption is what is said, or written, from one moment to another.
type caption struct {
	from, to time.Duration
	text     string
}

type captionTrack struct {
	Address  string `json:"baseUrl"`
	Language string `json:"languageCode"`
	Kind     string `json:"kind"` // asr if a machine wrote them
}

func (t captionTrack) automatic() bool { return t.Kind == "asr" }

type videoData struct {
	Status struct {
		Status string `json:"status"`
		Reason string `json:"reason"`
	} `json:"playabilityStatus"`
	Details struct {
		Title       string `json:"title"`
		Author      string `json:"author"`
		Description string `json:"shortDescription"`
		Seconds     string `json:"lengthSeconds"`
	} `json:"videoDetails"`
	Captions struct {
		List struct {
			Tracks []captionTrack `json:"captionTracks"`
			Audio  []struct {
				Usual int `json:"defaultCaptionTrackIndex"`
			} `json:"audioTracks"`
		} `json:"playerCaptionsTracklistRenderer"`
	} `json:"captions"`
}

// track is the best one in a language, or in that of the video. People write better ones
// than a machine does.
func (d videoData) track(language string) (captionTrack, bool) {
	tracks := d.Captions.List.Tracks
	if len(tracks) == 0 {
		return captionTrack{}, false
	}
	if language == "" {
		if spoken := slices.IndexFunc(tracks, captionTrack.automatic); spoken >= 0 {
			language = tracks[spoken].Language
		} else if audio := d.Captions.List.Audio; len(audio) > 0 && audio[0].Usual >= 0 && audio[0].Usual < len(tracks) {
			return tracks[audio[0].Usual], true
		} else {
			return tracks[0], true
		}
	}
	base := func(code string) string { code, _, _ = strings.Cut(strings.ToLower(code), "-"); return code }
	same := slices.DeleteFunc(slices.Clone(tracks), func(t captionTrack) bool { return base(t.Language) != base(language) })
	if len(same) == 0 {
		return captionTrack{}, false
	}
	return slices.MinFunc(same, func(a, b captionTrack) int {
		worse := func(t captionTrack) (n int) {
			if t.automatic() {
				n += 2
			}
			if !strings.EqualFold(t.Language, language) {
				n++
			}
			return n
		}
		return cmp.Compare(worse(a), worse(b))
	}), true
}

// fetchVideo gets what is said in a video, with the time, and what its owner wrote about it.
func (a *WebAccess) fetchVideo(ctx context.Context, v video) (source, error) {
	var data videoData
	err := errSource
	for _, app := range youTubeApps {
		if data, err = a.askYouTube(ctx, v, app.name, app.version); err == nil {
			break
		}
	}
	if err != nil {
		return source{}, err
	}
	if data.Status.Status != "OK" {
		return source{}, problem("source_unavailable", "YouTube doesn't give this video: "+cmp.Or(strings.TrimRight(offset.Left(data.Status.Reason, 200), ". "), "it says no reason")+". Try another source.")
	}
	page := source{url: v.address(), html: true}
	page.title = data.Details.Title
	var b strings.Builder
	fmt.Fprintf(&b, "# %s\n\nA video by %s", data.Details.Title, data.Details.Author)
	if seconds, err := strconv.Atoi(data.Details.Seconds); err == nil && seconds > 0 {
		b.WriteString(", " + moment(time.Duration(seconds)*time.Second) + " long")
	}
	b.WriteString(".\n")
	if about := strings.TrimSpace(data.Details.Description); about != "" {
		b.WriteString("\n## Description\n\n" + offset.Left(about, 4<<10) + "\n")
	}
	track, ok := data.track(v.language)
	var others []string
	for _, t := range data.Captions.List.Tracks {
		if t.Language != track.Language && !slices.Contains(others, t.Language) {
			others = append(others, t.Language)
		}
	}
	switch {
	case !ok && len(others) > 0:
		return source{}, problem("not_found", "There are no captions in this language. There are: "+strings.Join(others, ", ")+".")
	case !ok:
		b.WriteString("\n## Captions\n\nThis video has no captions, so nobody can read what is said in it.")
	default:
		if page.captions, err = a.captionsOf(ctx, track); err != nil {
			return source{}, err
		}
		b.WriteString("\n## Captions\n\nLanguage: " + track.Language)
		if track.automatic() {
			b.WriteString(", written by a machine, so names and rare words can be wrong")
		}
		b.WriteString(".")
		if len(others) > 0 {
			b.WriteString(" With &lang= behind the address there are also: " + strings.Join(others, ", ") + ".")
		}
		b.WriteString(" To cite or link a moment such as 2:19, add &t=139s to the address. download saves them as subtitles if the path ends in .srt or .vtt.\n\n" + spoken(page.captions))
	}
	page.text = b.String()
	return page, nil
}

func (a *WebAccess) askYouTube(ctx context.Context, v video, app, version string) (out videoData, err error) {
	type client struct {
		Name     string `json:"clientName"`
		Version  string `json:"clientVersion"`
		Language string `json:"hl"`
	}
	body, err := json.Marshal(map[string]any{"videoId": v.id, "context": map[string]any{"client": client{app, version, "en"}}})
	if err != nil {
		return out, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, youTube+"/youtubei/v1/player?prettyPrint=false", bytes.NewReader(body))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", userAgent)
	res, err := a.pages.Do(req)
	if err != nil {
		return out, lost(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return out, problem("source_unavailable", fmt.Sprintf("YouTube answered with %d. Try another source.", res.StatusCode))
	}
	if err := json.UnmarshalRead(io.LimitReader(res.Body, maxPage), &out); err != nil {
		return out, errSource
	}
	return out, nil
}

// A course of 25 hours has 4 MB, and automatic captions need more than that, because they
// have the time of each word.
const maxCaptions = 4 * maxPage

// captionsOf gets the captions of a video, in the order of their time.
func (a *WebAccess) captionsOf(ctx context.Context, t captionTrack) ([]caption, error) {
	at, err := url.Parse(t.Address)
	if err != nil || at.Scheme+"://"+at.Host != youTube {
		return nil, errSource
	}
	q := at.Query()
	q.Set("fmt", "json3")
	at.RawQuery = q.Encode()
	res, err := a.get(ctx, at.String(), "application/json")
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var data struct {
		Events []struct {
			From   int64 `json:"tStartMs"`
			Length int64 `json:"dDurationMs"`
			Parts  []struct {
				Text string `json:"utf8"`
			} `json:"segs"`
		} `json:"events"`
	}
	if err := json.UnmarshalRead(io.LimitReader(res.Body, maxCaptions), &data); err != nil {
		return nil, errSource
	}
	var out []caption
	for _, event := range data.Events {
		var text strings.Builder
		for _, part := range event.Parts {
			text.WriteString(part.Text)
		}
		said := strings.TrimSpace(strings.ToValidUTF8(strings.ReplaceAll(text.String(), "\u200b", ""), ""))
		if said == "" {
			continue
		}
		from := time.Duration(event.From) * time.Millisecond
		if n := len(out); n > 0 {
			// Automatic ones stay in sight while the next one comes.
			out[n-1].to = min(out[n-1].to, max(from, out[n-1].from))
		}
		out = append(out, caption{from, from + time.Duration(event.Length)*time.Millisecond, said})
	}
	if len(out) == 0 {
		return nil, problem("source_unavailable", "YouTube didn't give the captions of this video. Try again later.")
	}
	return out, nil
}

// Captions are short, so some of them share a line. The time of a line is still close to
// each of its words.
const lineOfCaptions = 10 * time.Second

var momentInText = regexp.MustCompile(`(?m)^\[\d+(?::\d\d)+\] `)

func spoken(captions []caption) string {
	var b strings.Builder
	var began time.Duration
	for i, c := range captions {
		switch {
		case i == 0 || c.from-began >= lineOfCaptions:
			if i > 0 {
				b.WriteByte('\n')
			}
			began = c.from
			b.WriteString("[" + moment(began) + "] ")
		default:
			b.WriteByte(' ')
		}
		b.WriteString(strings.Join(strings.Fields(c.text), " "))
	}
	return b.String()
}

// moment is a time as YouTube shows it, such as 2:05 or 1:02:05.
func moment(d time.Duration) string {
	s := int(d.Seconds())
	if s >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", s/3600, s/60%60, s%60)
	}
	return fmt.Sprintf("%d:%02d", s/60, s%60)
}

var emptyLines = regexp.MustCompile(`\s*\n\s*`)

// subtitleFile has the captions as a file.
func subtitleFile(captions []caption, extension string) []byte {
	var b bytes.Buffer
	point := ","
	if extension == "vtt" {
		b.WriteString("WEBVTT\n\n")
		point = "."
	}
	at := func(d time.Duration) string {
		ms := d.Milliseconds()
		return fmt.Sprintf("%02d:%02d:%02d%s%03d", ms/3600000, ms/60000%60, ms/1000%60, point, ms%1000)
	}
	for i, c := range captions {
		// An empty line would end it.
		text := emptyLines.ReplaceAllString(c.text, "\n")
		if extension == "vtt" {
			text = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(text)
		} else {
			fmt.Fprintf(&b, "%d\n", i+1)
		}
		fmt.Fprintf(&b, "%s --> %s\n%s\n\n", at(c.from), at(c.to), text)
	}
	return b.Bytes()
}
