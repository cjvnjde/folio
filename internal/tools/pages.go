package tools

import (
	"cmp"
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// A source is a page that was read, as text, or what a search told about one.
type source struct {
	url     string   // after redirects
	webPage          // what a model gets of it
	cut     bool     // the page is longer than what was read
	found   string   // the excerpts of searches
	copies  []string // other addresses of the same paper
	starts  []int    // of the pages of a PDF, in the text
	doc     *docView // of a DOCX, XLSX, PPTX, EPUB or IPYNB document
	body    []byte   // of a picture or a PDF, while it is open
	read    time.Time
	html    bool // it is a web page, and not a file

	captions []caption // of a video
}

// shelf keeps the pages that were read last. The parts of a long page fit together
// then, and a quote is compared with the page that the model has read.
type shelf struct {
	mu    sync.Mutex
	pages map[string]*source
	order []string // the oldest first
	size  int
}

const (
	shelfBytes = 32 << 20
	foundBytes = 16 << 10 // of excerpts, for each page
)

// words are the text without what stands between the words of a video.
func (s source) words() string {
	if s.captions == nil {
		return s.text
	}
	return momentInText.ReplaceAllString(s.text, "")
}

// bare is an address without the place in the page or the moment of a video.
func bare(address string) string {
	if v, ok := videoAt(address); ok {
		return v.address()
	}
	address, _, _ = strings.Cut(strings.TrimSpace(address), "#")
	return address
}

func (s *shelf) get(address string) (source, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if one := s.pages[bare(address)]; one != nil {
		return *one, true
	}
	return source{}, false
}

// put changes what is known about a page.
func (s *shelf) put(address string, change func(*source)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pages == nil {
		s.pages = map[string]*source{}
	}
	address = bare(address)
	one := s.pages[address]
	if one == nil {
		one = &source{}
		s.pages[address] = one
	} else {
		s.size -= len(one.text) + len(one.found)
		s.order = slices.DeleteFunc(s.order, func(other string) bool { return other == address })
	}
	change(one)
	s.size += len(one.text) + len(one.found)
	for s.order = append(s.order, address); s.size > shelfBytes && len(s.order) > 1; s.order = s.order[1:] {
		oldest := s.pages[s.order[0]]
		s.size -= len(oldest.text) + len(oldest.found)
		delete(s.pages, s.order[0])
	}
}

// page is a page with its text. A copy from after some time is new enough, and kept tells
// that it is one.
func (a *WebAccess) page(ctx context.Context, address string, since time.Time) (page source, kept bool, err error) {
	if page, _ = a.shelf.get(address); page.text != "" && !since.IsZero() && page.read.After(since) {
		return page, true, nil
	}
	page, err = a.fetch(ctx, address)
	return page, false, err
}

// Quoted looks for a quote on a page, which it reads if nobody did lately. An error
// says that it can't be read.
func (a *WebAccess) Quoted(ctx context.Context, address, quote string) (Quoted, error) {
	page, known := a.shelf.get(address)
	if known && !Says(page.words(), quote) && Says(page.found, quote) {
		return Quoted{Title: page.title, Found: true}, nil
	}
	// The words can come from a free copy, while the page of the journal has only a summary.
	for _, other := range page.copies {
		if one, _ := a.shelf.get(other); Says(one.text, quote) {
			return paper{cmp.Or(page.title, one.title), one.text, one.starts}.quoted(quote)
		}
	}
	if page.text == "" {
		title := page.title
		var err error
		if page, err = a.fetch(ctx, address); err == nil && page.text == "" {
			err = errWeb
		}
		if err != nil {
			return Quoted{Title: title}, err
		}
	}
	return paper{page.title, page.words(), page.starts}.quoted(quote)
}

const iconBytes = 64 << 10

// Browsers show these without running anything in them, as an SVG could.
var iconTypes = []string{"image/x-icon", "image/vnd.microsoft.icon", "image/png", "image/gif", "image/jpeg", "image/webp"}

// Icon is the small picture that stands for the site of a page.
func (a *WebAccess) Icon(ctx context.Context, address string) ([]byte, error) {
	at, err := url.Parse(address)
	if err != nil || !webURL(at) {
		return nil, errWeb
	}
	page, _ := a.shelf.get(address)
	icons := []string{"/favicon.ico"}
	if page.icon != "" {
		icons = []string{page.icon, "/favicon.ico"}
	}
	for _, icon := range icons {
		to, err := at.Parse(icon)
		if err != nil || !webURL(to) {
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, to.String(), nil)
		if err != nil {
			continue
		}
		req.Header.Set("User-Agent", userAgent)
		res, err := a.pages.Do(req)
		if err != nil {
			continue
		}
		data, err := io.ReadAll(io.LimitReader(res.Body, iconBytes+1))
		res.Body.Close()
		if err == nil && res.StatusCode == 200 && len(data) <= iconBytes && slices.Contains(iconTypes, http.DetectContentType(data)) {
			return data, nil
		}
	}
	return nil, errors.New("no icon")
}

// WebSearch is what a search looks for.
type WebSearch struct {
	Query string
	Since string // day, week, month, year or empty
	Page  int    // from 1
}

// WebResult is a page that a search found.
type WebResult struct {
	Title   string `json:"title"`
	URL     string `json:"url"`
	Content string `json:"content,omitempty"`
	Date    string `json:"date,omitempty"`
}

// Start is the first moment of the time that Since names, or zero.
func (w WebSearch) Start(now time.Time) time.Time {
	switch w.Since {
	case "day":
		return now.AddDate(0, 0, -1)
	case "week":
		return now.AddDate(0, 0, -7)
	case "month":
		return now.AddDate(0, -1, 0)
	case "year":
		return now.AddDate(-1, 0, 0)
	}
	return time.Time{}
}

// remember keeps the excerpts of a search. Some pages can't be opened, and then
// they are all that a quote can come from.
func (a *WebAccess) remember(results []WebResult) {
	for _, r := range results {
		a.shelf.put(r.URL, func(s *source) {
			if s.title == "" {
				s.title = r.Title
			}
			if !strings.Contains(s.found, r.Content) && len(s.found)+len(r.Content) < foundBytes {
				s.found += r.Content + "\n"
			}
		})
	}
}
