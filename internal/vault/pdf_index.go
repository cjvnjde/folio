package vault

import (
	"context"
	"encoding/json/v2"
	"io"
	"path"
	"strings"
	"time"
)

// PDFExtractor reads the title and per-page plain text of a PDF file.
// Injected from cmd/workspace so vault stays independent of internal/pdf.
type PDFExtractor func(ctx context.Context, data []byte) (title string, pages []string, err error)

// SemanticSearcher finds notes and indexed PDFs by meaning using stored embeddings.
// Injected from cmd/workspace when semantic search is configured.
type SemanticSearcher func(ctx context.Context, query, folder string) []Hit

const pdfSchema = `
CREATE TABLE IF NOT EXISTS vault_pdf_text(
 hash TEXT PRIMARY KEY NOT NULL CHECK(hash<>''),
 title TEXT NOT NULL,
 pages BLOB NOT NULL,
 updated_at INTEGER NOT NULL
);`

// indexedPDF holds the cached extracted text and lexical stats for one PDF content hash.
type indexedPDF struct {
	title  string
	pages  []string
	search []searchable
	failed bool // remember unreadable/locked/oversized PDFs for this hash so we don't spin
}

// WatchPDFIndex notifies when a PDF attachment's text is newly extracted or loaded into cache.
func (s *Store) WatchPDFIndex() (<-chan struct{}, func()) { return s.pdfIndexed.Watch() }

// SetPDFExtractor installs the PDF text extractor used to index PDF attachments offline.
func (s *Store) SetPDFExtractor(fn PDFExtractor) {
	s.pdfMu.Lock()
	s.pdfExtract = fn
	s.pdfMu.Unlock()
}

// SetSemanticSearch installs an optional semantic searcher for /api/search/semantic
// and opt-in AI/MCP semantic search.
func (s *Store) SetSemanticSearch(fn SemanticSearcher) {
	s.pdfMu.Lock()
	s.semanticSearch = fn
	s.pdfMu.Unlock()
}

// SemanticSearch finds conceptually related notes and indexed PDFs when semantic
// search is configured and ready. Always returns a non-nil slice.
func (s *Store) SemanticSearch(ctx context.Context, query, folder string) []Hit {
	query = strings.TrimSpace(query)
	if query == "" || len(query) > 4096 {
		return []Hit{}
	}
	folder = strings.Trim(folder, "/")
	if folder != "" {
		s.mu.RLock()
		if h := s.items[folder]; h != nil && h.Kind == KindFolder {
			folder = h.Path
		}
		s.mu.RUnlock()
	}
	s.pdfMu.RLock()
	fn := s.semanticSearch
	s.pdfMu.RUnlock()
	if fn == nil {
		return []Hit{}
	}
	hits := fn(ctx, query, folder)
	if hits == nil {
		return []Hit{}
	}
	return hits
}

// IsPDF reports whether a vault path names a PDF attachment.
func IsPDF(p string) bool {
	return strings.EqualFold(path.Ext(p), ".pdf")
}

// loadPDFCache reads previously extracted PDF page texts for active PDF entries.
func (s *Store) loadPDFCache() error {
	hashes := make(map[string]bool)
	for _, h := range s.items {
		if !h.Deleted && h.Kind == KindAsset && IsPDF(h.Path) && h.Hash != "" {
			hashes[h.Hash] = true
		}
	}
	if len(hashes) == 0 {
		return nil
	}
	rows, err := s.db.Query(`SELECT hash, title, pages FROM vault_pdf_text`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var h, title string
		var raw []byte
		if err := rows.Scan(&h, &title, &raw); err != nil {
			return err
		}
		if !hashes[h] {
			continue
		}
		var pages []string
		if json.Unmarshal(raw, &pages) != nil {
			continue
		}
		s.pdfCache[h] = buildIndexedPDF(title, pages)
	}
	return rows.Err()
}

func buildIndexedPDF(title string, pages []string) *indexedPDF {
	stats := make([]searchable, len(pages))
	for i, page := range pages {
		stats[i] = newSearchable(page)
	}
	return &indexedPDF{title: title, pages: pages, search: stats}
}

// PDFPages returns the cached extracted title and pages for an active PDF entry, if indexed.
func (s *Store) PDFPages(id string) (title string, pages []string, ok bool) {
	s.mu.RLock()
	h := s.items[id]
	var hash string
	if h != nil && !h.Deleted && h.Kind == KindAsset && IsPDF(h.Path) {
		hash = h.Hash
	}
	s.mu.RUnlock()
	if hash == "" {
		return "", nil, false
	}
	s.pdfMu.RLock()
	cached := s.pdfCache[hash]
	s.pdfMu.RUnlock()
	if cached == nil || cached.failed {
		return "", nil, false
	}
	out := make([]string, len(cached.pages))
	copy(out, cached.pages)
	return cached.title, out, true
}

// SearchStats returns offline lexical index counts for notes and PDFs.
func (s *Store) SearchStats() SearchIndexStats {
	s.mu.RLock()
	var stats SearchIndexStats
	var pdfHashes []string
	for _, h := range s.items {
		if h.Deleted {
			continue
		}
		switch {
		case h.Kind == KindNote:
			stats.Notes++
		case h.Kind == KindAsset && IsPDF(h.Path) && h.Hash != "":
			pdfHashes = append(pdfHashes, h.Hash)
		}
	}
	s.mu.RUnlock()

	s.pdfMu.RLock()
	for _, hash := range pdfHashes {
		cached := s.pdfCache[hash]
		if cached == nil {
			stats.PDFPending++
			continue
		}
		if !cached.failed {
			stats.PDFs++
			stats.PDFPages += len(cached.pages)
		}
	}
	s.pdfMu.RUnlock()
	return stats
}

// RunPDFIndexer extracts text from unindexed PDF attachments one at a time in the
// background, pacing work gently so low-power servers (like a Raspberry Pi 5) stay
// responsive.
func (s *Store) RunPDFIndexer(ctx context.Context) {
	events, stop := s.Subscribe()
	defer stop()

	// Initial pass shortly after startup.
	s.indexPendingPDFs(ctx, 150*time.Millisecond)
	for {
		select {
		case <-ctx.Done():
			return
		case <-events:
			// Debounce rapid edits/uploads before scanning for new PDFs.
			timer := time.NewTimer(500 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
			s.indexPendingPDFs(ctx, 150*time.Millisecond)
		}
	}
}

// IndexPDFsNow synchronously extracts any unindexed PDFs in the vault. Intended for
// tests and explicit rebuilds.
func (s *Store) IndexPDFsNow(ctx context.Context) {
	s.indexPendingPDFs(ctx, 0)
}

func (s *Store) indexPendingPDFs(ctx context.Context, pace time.Duration) {
	s.pdfMu.RLock()
	extract := s.pdfExtract
	s.pdfMu.RUnlock()
	if extract == nil {
		return
	}

	type job struct {
		id, hash string
	}
	s.mu.RLock()
	var todo []job
	seenHash := make(map[string]bool)
	s.pdfMu.RLock()
	for id, h := range s.items {
		if h.Deleted || h.Kind != KindAsset || !IsPDF(h.Path) || h.Hash == "" || seenHash[h.Hash] {
			continue
		}
		if s.pdfCache[h.Hash] != nil {
			continue
		}
		seenHash[h.Hash] = true
		todo = append(todo, job{id: id, hash: h.Hash})
	}
	s.pdfMu.RUnlock()
	s.mu.RUnlock()

	for i, j := range todo {
		if ctx.Err() != nil {
			return
		}
		if i > 0 && pace > 0 {
			timer := time.NewTimer(pace)
			select {
			case <-ctx.Done():
				timer.Stop()
				return
			case <-timer.C:
			}
		}
		// Check SQLite first in case a restored/moved PDF already has a cached row.
		if s.loadOnePDF(j.hash) {
			s.pdfIndexed.Ring()
			continue
		}
		rc, err := s.Stored(j.hash)
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(rc, 64<<20+1))
		rc.Close()
		if readErr != nil || len(data) > 64<<20 {
			s.markPDFFailed(j.hash)
			continue
		}
		title, pages, err := extract(ctx, data)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			s.markPDFFailed(j.hash)
			continue
		}
		raw, err := json.Marshal(pages)
		if err != nil {
			continue
		}
		_, _ = s.db.ExecContext(ctx,
			`INSERT INTO vault_pdf_text(hash, title, pages, updated_at) VALUES (?,?,?,?)
			 ON CONFLICT(hash) DO UPDATE SET title=excluded.title, pages=excluded.pages, updated_at=excluded.updated_at`,
			j.hash, title, raw, time.Now().UnixMilli(),
		)
		s.pdfMu.Lock()
		s.pdfCache[j.hash] = buildIndexedPDF(title, pages)
		s.pdfMu.Unlock()
		s.pdfIndexed.Ring()
	}
}

func (s *Store) loadOnePDF(hash string) bool {
	var title string
	var raw []byte
	if err := s.db.QueryRow(`SELECT title, pages FROM vault_pdf_text WHERE hash=?`, hash).Scan(&title, &raw); err != nil {
		return false
	}
	var pages []string
	if json.Unmarshal(raw, &pages) != nil {
		return false
	}
	s.pdfMu.Lock()
	s.pdfCache[hash] = buildIndexedPDF(title, pages)
	s.pdfMu.Unlock()
	return true
}

func (s *Store) markPDFFailed(hash string) {
	s.pdfMu.Lock()
	s.pdfCache[hash] = &indexedPDF{failed: true}
	s.pdfMu.Unlock()
}
