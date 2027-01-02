package ai

import (
	"bytes"
	"context"
	"log"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"folio/internal/document"
	"folio/internal/links"
	"folio/internal/tools"
	"folio/internal/vault"
)

// The assistant writes a source as a link right behind what it says, with the exact
// words of the page or note as the title of the link. A model can make up a quote, or
// remember one wrongly. So Folio looks for it in the source once the answer is there,
// and the owner sees what came of that.

const (
	maxSources  = 100
	sourcesTime = 20 * time.Second // for all of an answer
	iconTime    = 5 * time.Second
	iconAge     = 30 * 24 * time.Hour
	// So many sources are read at the same time.
	sourceReaders = 8
)

// The icons of the sites that answers cite. An empty one is of a site that has none.
const iconSchema = `
CREATE TABLE IF NOT EXISTS ai_icons (
 site TEXT PRIMARY KEY,
 icon BLOB NOT NULL,
 at INTEGER NOT NULL
);`

// prove looks for the words of citations, at most maxSources of them. Their links start
// from a note.
func (s *Service) prove(ctx context.Context, w *work, note string, cited []links.Citation) []Source {
	if len(cited) == 0 {
		return nil
	}
	w.report("Checking the sources…")
	ctx, stop := context.WithTimeout(ctx, sourcesTime)
	defer stop()
	list := make([]Source, min(len(cited), maxSources))
	var wait sync.WaitGroup
	places := make(chan struct{}, sourceReaders)
	for i := range list {
		one := &list[i]
		*one = Source{URL: cited[i].Target, Quote: cited[i].Quote, Check: SourceCheckUnread}
		if siteOf(one.URL) == "" {
			w.checkFile(ctx, note, one)
			continue
		}
		wait.Go(func() {
			defer survive("AI source", func() {})
			places <- struct{}{}
			defer func() { <-places }()
			quote, err := w.web.Quoted(ctx, one.URL, one.Quote)
			if one.Title = quote.Title; err == nil {
				one.Check, one.Page = checked(quote.Found), quote.Page
			}
		})
	}
	wait.Wait()
	s.hangIcons(ctx, w.web, list)
	return list
}

// proveReply verifies quoted passages in a chat reply and, when a Decisions model is
// configured, checks whether each found quote supports the claim written beside it.
func (s *Service) proveReply(ctx context.Context, w *work, note, reply string, cited []links.Citation) []Source {
	list := s.prove(ctx, w, note, cited)
	if len(list) > 0 && reply != "" && s.hasDecisionModel() {
		s.verifyClaims(ctx, w, reply, cited, list)
	}
	return list
}

func checked(found bool) SourceCheck {
	if found {
		return SourceCheckFound
	}
	return SourceCheckMissing
}

// checkFile looks for the quote in a note (with the changes of the run), a PDF,
// a supported structured document (.docx, .xlsx, .pptx, .epub, .ipynb), or a plain text file.
func (w *work) checkFile(ctx context.Context, note string, one *Source) {
	at, _, _ := strings.Cut(one.URL, "#")
	if name, err := url.PathUnescape(at); err == nil {
		at = name
	}
	c := tools.Call{Files: w.staged, Note: note}
	find := func(state tools.State) (doc vault.Document, err error) {
		if doc, err = c.Find(tools.Target{Ref: strings.TrimPrefix(at, "/"), State: state}); err != nil {
			doc, err = c.Find(tools.Target{Ref: at, State: state})
		}
		return doc, err
	}
	doc, err := find(tools.InPlace)
	if err != nil {
		return
	}
	if doc.Kind == vault.KindNote {
		if full, err := find(tools.NoteInPlace); err == nil {
			line := tools.SaysLine(full.Text, one.Quote)
			found := line > 0 || tools.Says(full.Text, one.Quote) || tools.Says(links.Plain(full.Text), one.Quote)
			one.Title, one.Check, one.Line = strings.TrimSuffix(full.Path, ".md"), checked(found), line
		}
		return
	}
	if doc.Kind != vault.KindAsset {
		return
	}
	one.Title = doc.Path
	data, err := readAsset(w.staged, doc.Entry)
	if err != nil {
		return
	}
	switch {
	case strings.EqualFold(path.Ext(doc.Path), ".pdf"):
		if quote, err := tools.QuotedInPDF(ctx, w.pdfs, data, one.Quote); err == nil {
			one.Check, one.Page = checked(quote.Found), quote.Page
		}
	case document.Supported(doc.Path):
		if quote, err := tools.QuotedInDocument(ctx, doc.Path, data, one.Quote); err == nil {
			one.Check = checked(quote.Found)
		}
	case vault.TextPath(doc.Path):
		if utf8.Valid(data) && bytes.IndexByte(data, 0) < 0 {
			text := string(data)
			line := tools.SaysLine(text, one.Quote)
			one.Check, one.Line = checked(line > 0 || tools.Says(text, one.Quote)), line
		}
	}
}

// siteOf is the name of the site of a web address, or empty for another link.
func siteOf(address string) string {
	at, err := url.Parse(address)
	if err != nil || at.Scheme != "http" && at.Scheme != "https" {
		return ""
	}
	return strings.ToLower(at.Hostname())
}

// hangIcons gets the icons of the sites that Folio doesn't have yet.
func (s *Service) hangIcons(ctx context.Context, web *tools.WebAccess, list []Source) {
	ctx, stop := context.WithTimeout(ctx, iconTime)
	defer stop()
	has := map[string]bool{}
	var wait sync.WaitGroup
	var mu sync.Mutex
	for _, one := range list {
		site := siteOf(one.URL)
		mu.Lock()
		_, seen := has[site]
		mu.Unlock()
		if seen || site == "" {
			continue
		}
		var size int
		if s.db.QueryRowContext(ctx, `SELECT length(icon) FROM ai_icons WHERE site=? AND at>?`, site, time.Now().Add(-iconAge).UnixMilli()).Scan(&size) == nil {
			mu.Lock()
			has[site] = size > 0
			mu.Unlock()
			continue
		}
		mu.Lock()
		has[site] = false
		mu.Unlock()
		wait.Go(func() {
			defer survive("AI icon", func() {})
			icon, err := web.Icon(ctx, one.URL)
			if err != nil && ctx.Err() != nil {
				return
			}
			at := time.Now()
			if err != nil {
				at = at.Add(24*time.Hour - iconAge) // The site can have a bad day.
			}
			if _, err := s.db.Exec(`INSERT INTO ai_icons(site,icon,at) VALUES (?1,COALESCE(?2,x''),?3) ON CONFLICT(site) DO UPDATE SET icon=excluded.icon,at=excluded.at`, site, icon, at.UnixMilli()); err != nil {
				log.Printf("ai icons: %v", err)
				return
			}
			mu.Lock()
			has[site] = len(icon) > 0
			mu.Unlock()
		})
	}
	wait.Wait()
	for i := range list {
		list[i].Icon = has[siteOf(list[i].URL)]
	}
}

// icon sends the icon of a site. Only the server ever asks the site itself.
func (s *Service) icon(w http.ResponseWriter, r *http.Request) {
	var data []byte
	if s.db.QueryRowContext(r.Context(), `SELECT icon FROM ai_icons WHERE site=? AND length(icon)>0`, r.PathValue("site")).Scan(&data) != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", http.DetectContentType(data))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=604800")
	_, _ = w.Write(data)
}
