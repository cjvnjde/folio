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

// DocumentExtractor reads the title and per-section text of a rich document
// (.docx, .xlsx, .pptx, .epub, .ipynb). Injected from cmd/workspace so vault
// stays independent of internal/document.
type DocumentExtractor func(ctx context.Context, path string, data []byte) (title string, sections []string, err error)

// SemanticSearcher finds notes and indexed PDFs by meaning using stored embeddings.
// Injected from cmd/workspace when semantic search is configured.
type SemanticSearcher func(ctx context.Context, query, folder string) ([]Hit, error)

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

// SetDocumentExtractor installs the multi-format document text extractor used to index
// DOCX, XLSX, PPTX, EPUB, and IPYNB attachments offline alongside PDFs.
func (s *Store) SetDocumentExtractor(fn DocumentExtractor) {
	s.pdfMu.Lock()
	s.docExtract = fn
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
func (s *Store) SemanticSearch(ctx context.Context, query, folder string) ([]Hit, error) {
	query = strings.TrimSpace(query)
	if query == "" || len(query) > 4096 {
		return []Hit{}, nil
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
		return []Hit{}, nil
	}
	hits, err := fn(ctx, query, folder)
	if hits == nil {
		hits = []Hit{}
	}
	return hits, err
}

// IsPDF reports whether a vault path names a PDF attachment.
func IsPDF(p string) bool {
	return strings.EqualFold(path.Ext(p), ".pdf")
}

// IsIndexedDocument reports whether a vault path names a rich document attachment
// (.docx, .xlsx, .pptx, .epub, .ipynb) indexed for full-text and semantic search.
func IsIndexedDocument(p string) bool {
	switch strings.ToLower(path.Ext(p)) {
	case ".docx", ".xlsx", ".pptx", ".epub", ".ipynb":
		return true
	default:
		return false
	}
}

func isIndexedAsset(p string) bool {
	return IsPDF(p) || IsIndexedDocument(p)
}

// loadPDFCache reads previously extracted PDF and document texts for active entries.
// Texts of files that no entry has any more are removed.
func (s *Store) loadPDFCache() error {
	active := make(map[string]bool) // by content hash, false for one in the trash
	for _, h := range s.items {
		if h.Kind == KindAsset && isIndexedAsset(h.Path) && h.Hash != "" {
			active[h.Hash] = active[h.Hash] || !h.Deleted
		}
	}
	rows, err := s.db.Query(`SELECT hash, title, pages FROM vault_pdf_text`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var orphans []string
	for rows.Next() {
		var h, title string
		var raw []byte
		if err := rows.Scan(&h, &title, &raw); err != nil {
			return err
		}
		if found, known := active[h]; !known {
			orphans = append(orphans, h)
			continue
		} else if !found {
			continue
		}
		var pages []string
		if json.Unmarshal(raw, &pages) != nil {
			continue
		}
		s.pdfCache[h] = buildIndexedPDF(title, pages)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, h := range orphans {
		if _, err := s.db.Exec(`DELETE FROM vault_pdf_text WHERE hash=?`, h); err != nil {
			return err
		}
	}
	return nil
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

// DocumentSections returns the cached extracted title and sections for an active
// indexed PDF or rich document entry.
func (s *Store) DocumentSections(id string) (title string, sections []string, isPDF bool, ok bool) {
	s.mu.RLock()
	h := s.items[id]
	var hash string
	if h != nil && !h.Deleted && h.Kind == KindAsset && isIndexedAsset(h.Path) {
		hash = h.Hash
		isPDF = IsPDF(h.Path)
	}
	s.mu.RUnlock()
	if hash == "" {
		return "", nil, false, false
	}
	s.pdfMu.RLock()
	cached := s.pdfCache[hash]
	s.pdfMu.RUnlock()
	if cached == nil || cached.failed {
		return "", nil, false, false
	}
	out := make([]string, len(cached.pages))
	copy(out, cached.pages)
	return cached.title, out, isPDF, true
}

// SearchStats returns offline lexical index counts for notes, PDFs, and rich documents.
func (s *Store) SearchStats() SearchIndexStats {
	s.mu.RLock()
	var stats SearchIndexStats
	var pdfHashes, docHashes []string
	for _, h := range s.items {
		if h.Deleted {
			continue
		}
		switch {
		case h.Kind == KindNote:
			stats.Notes++
		case h.Kind == KindAsset && IsPDF(h.Path) && h.Hash != "":
			pdfHashes = append(pdfHashes, h.Hash)
		case h.Kind == KindAsset && IsIndexedDocument(h.Path) && h.Hash != "":
			docHashes = append(docHashes, h.Hash)
		}
	}
	s.mu.RUnlock()

	s.pdfMu.RLock()
	hasDocExtract := s.docExtract != nil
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
	for _, hash := range docHashes {
		cached := s.pdfCache[hash]
		if cached == nil {
			if hasDocExtract {
				stats.DocsPending++
			}
			continue
		}
		if !cached.failed {
			stats.Docs++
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
	pdfExtract := s.pdfExtract
	docExtract := s.docExtract
	s.pdfMu.RUnlock()
	if pdfExtract == nil && docExtract == nil {
		return
	}

	type job struct {
		id, path, hash string
		isPDF          bool
	}
	s.mu.RLock()
	var todo []job
	seenHash := make(map[string]bool)
	s.pdfMu.RLock()
	for id, h := range s.items {
		if h.Deleted || h.Kind != KindAsset || h.Hash == "" || seenHash[h.Hash] {
			continue
		}
		isPDF := IsPDF(h.Path)
		if isPDF && pdfExtract == nil {
			continue
		}
		if !isPDF && (!IsIndexedDocument(h.Path) || docExtract == nil) {
			continue
		}
		if s.pdfCache[h.Hash] != nil {
			continue
		}
		seenHash[h.Hash] = true
		todo = append(todo, job{id: id, path: h.Path, hash: h.Hash, isPDF: isPDF})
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
		// Check SQLite first in case a restored/moved file already has a cached row.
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
		var (
			title string
			pages []string
		)
		if j.isPDF {
			title, pages, err = pdfExtract(ctx, data)
		} else {
			title, pages, err = docExtract(ctx, j.path, data)
		}
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			s.markPDFFailed(j.hash)
			continue
		}
		if s.savePDFText(ctx, j.hash, title, pages) {
			s.pdfIndexed.Ring()
		}
	}
}

// savePDFText keeps an extracted text, unless the file was deleted for good or
// replaced while it was read. The lock holds off a purge until the text is there for
// it to remove.
func (s *Store) savePDFText(ctx context.Context, hash, title string, pages []string) bool {
	raw, err := json.Marshal(pages)
	if err != nil {
		return false
	}
	built := buildIndexedPDF(title, pages)
	s.mu.RLock()
	defer s.mu.RUnlock()
	if !s.hasContent(hash) {
		return false
	}
	_, _ = s.db.ExecContext(ctx,
		`INSERT INTO vault_pdf_text(hash, title, pages, updated_at) VALUES (?,?,?,?)
		 ON CONFLICT(hash) DO UPDATE SET title=excluded.title, pages=excluded.pages, updated_at=excluded.updated_at`,
		hash, title, raw, time.Now().UnixMilli(),
	)
	s.pdfMu.Lock()
	s.pdfCache[hash] = built
	s.pdfMu.Unlock()
	return true
}

// hasContent tells whether an entry has this content now, also one in the trash.
func (s *Store) hasContent(hash string) bool {
	for _, h := range s.items {
		if h.Kind == KindAsset && h.Hash == hash {
			return true
		}
	}
	return false
}

// loadOnePDF reads a stored text. Like savePDFText it holds off a purge until it is done.
func (s *Store) loadOnePDF(hash string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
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
