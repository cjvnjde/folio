package vault

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json/v2"
	"io"
	"path"
	"slices"
	"strings"
	"time"
)

// PDFExtractor reads the title and per-page plain text of a PDF file.
// Injected from cmd/workspace so vault stays independent of internal/pdf.
type PDFExtractor func(ctx context.Context, data []byte) (title string, pages []string, err error)

// DocumentExtractor reads the title and per-section text of a rich document
// such as a Word file or an e-book. Injected from cmd/workspace so vault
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
 updated_at INTEGER NOT NULL,
 version INTEGER NOT NULL DEFAULT 0
);`

// Which version of the readers made a stored text. Raise the one whose reader gets other
// text from the same file than before: Folio then reads the files once more after the
// update, and searches the old text until it has the new one.
const (
	pdfTextVersion      = 0
	documentTextVersion = 2
)

func textVersion(isPDF bool) int {
	if isPDF {
		return pdfTextVersion
	}
	return documentTextVersion
}

// indexedPDF holds the cached extracted text and lexical stats for one PDF content hash.
type indexedPDF struct {
	title  string
	pages  []string
	search []searchable
	sum    string // hash of the title and the pages
	// version is of the reader that made the text.
	version int
	failed  bool // remember unreadable/locked/oversized PDFs for this hash so we don't spin
}

// DocumentText is what Folio read in a PDF or another document.
type DocumentText struct {
	Title    string
	Sections []string // the pages of a PDF
	IsPDF    bool
	// Hash changes with the text, also when a new version of Folio reads the same file better.
	Hash string
	// Waiting is a file that nobody has read yet, and then it has no text here.
	Waiting bool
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
// attachments offline alongside PDFs, and what tells the files that it can read.
func (s *Store) SetDocumentExtractor(isDocument func(path string) bool, fn DocumentExtractor) {
	s.pdfMu.Lock()
	s.isDocument, s.docExtract = isDocument, fn
	s.pdfMu.Unlock()
}

// documents tells whether a path names a document other than a PDF that Folio indexes. Get it
// before pdfMu is held.
func (s *Store) documents() func(path string) bool {
	s.pdfMu.RLock()
	defer s.pdfMu.RUnlock()
	if s.isDocument == nil {
		return func(string) bool { return false }
	}
	return s.isDocument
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

// loadPDFCache reads previously extracted PDF and document texts for active entries.
// Texts of files that no entry has any more are removed.
func (s *Store) loadPDFCache() error {
	active := make(map[string]bool) // by content hash, false for one in the trash
	for _, h := range s.items {
		if h.Kind == KindAsset && h.Hash != "" {
			active[h.Hash] = active[h.Hash] || !h.Deleted
		}
	}
	rows, err := s.db.Query(`SELECT hash, title, pages, version FROM vault_pdf_text`)
	if err != nil {
		return err
	}
	defer rows.Close()
	var orphans []string
	for rows.Next() {
		var h, title string
		var raw []byte
		var version int
		if err := rows.Scan(&h, &title, &raw, &version); err != nil {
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
		s.pdfCache[h] = buildIndexedPDF(title, pages, version)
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

func buildIndexedPDF(title string, pages []string, version int) *indexedPDF {
	stats := make([]searchable, len(pages))
	sum := sha256.New()
	_, _ = io.WriteString(sum, title)
	for i, page := range pages {
		stats[i] = newSearchable(page)
		_, _ = io.WriteString(sum, "\x00"+page)
	}
	return &indexedPDF{title: title, pages: pages, search: stats, sum: hex.EncodeToString(sum.Sum(nil)), version: version}
}

// DocumentText returns the text of an active PDF or rich document entry that is indexed.
func (s *Store) DocumentText(id string) (text DocumentText, ok bool) {
	isDocument := s.documents()
	s.mu.RLock()
	h := s.items[id]
	var hash string
	if h != nil && !h.Deleted && h.Kind == KindAsset && (IsPDF(h.Path) || isDocument(h.Path)) {
		hash = h.Hash
		text.IsPDF = IsPDF(h.Path)
	}
	s.mu.RUnlock()
	if hash == "" {
		return DocumentText{}, false
	}
	s.pdfMu.RLock()
	cached := s.pdfCache[hash]
	s.pdfMu.RUnlock()
	if cached == nil || cached.failed {
		return DocumentText{Waiting: cached == nil}, false
	}
	text.Title, text.Sections, text.Hash = cached.title, slices.Clone(cached.pages), cached.sum
	return text, true
}

// SearchStats returns offline lexical index counts for notes, PDFs, and rich documents.
func (s *Store) SearchStats() SearchIndexStats {
	isDocument := s.documents()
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
		case h.Kind == KindAsset && isDocument(h.Path) && h.Hash != "":
			docHashes = append(docHashes, h.Hash)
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
	for _, hash := range docHashes {
		cached := s.pdfCache[hash]
		if cached == nil {
			stats.DocsPending++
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
	isDocument := s.documents()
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
		if !isPDF && !isDocument(h.Path) {
			continue
		}
		if cached := s.pdfCache[h.Hash]; cached != nil && (cached.failed || cached.version >= textVersion(isPDF)) {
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
		version := textVersion(j.isPDF)
		// Check SQLite first in case a restored/moved file already has a cached row.
		if found, current := s.loadOnePDF(j.hash, version); found {
			s.pdfIndexed.Ring()
			if current {
				continue
			}
		}
		rc, err := s.Stored(j.hash)
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(rc, 64<<20+1))
		rc.Close()
		if readErr != nil || len(data) > 64<<20 {
			s.markPDFFailed(j.hash, version)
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
			s.markPDFFailed(j.hash, version)
			continue
		}
		if s.savePDFText(ctx, j.hash, title, pages, version) {
			s.pdfIndexed.Ring()
		}
	}
}

// savePDFText keeps an extracted text, unless the file was deleted for good or
// replaced while it was read. The lock holds off a purge until the text is there for
// it to remove.
func (s *Store) savePDFText(ctx context.Context, hash, title string, pages []string, version int) bool {
	raw, err := json.Marshal(pages)
	if err != nil {
		return false
	}
	built := buildIndexedPDF(title, pages, version)
	s.mu.RLock()
	defer s.mu.RUnlock()
	if !s.hasContent(hash) {
		return false
	}
	_, _ = s.db.ExecContext(ctx,
		`INSERT INTO vault_pdf_text(hash, title, pages, updated_at, version) VALUES (?,?,?,?,?)
		 ON CONFLICT(hash) DO UPDATE SET title=excluded.title, pages=excluded.pages, updated_at=excluded.updated_at, version=excluded.version`,
		hash, title, raw, time.Now().UnixMilli(), version,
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

// loadOnePDF reads a stored text, and tells whether this version of the reader made it.
// Like savePDFText it holds off a purge until it is done.
func (s *Store) loadOnePDF(hash string, version int) (found, current bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var title string
	var raw []byte
	var stored int
	if err := s.db.QueryRow(`SELECT title, pages, version FROM vault_pdf_text WHERE hash=?`, hash).Scan(&title, &raw, &stored); err != nil {
		return false, false
	}
	var pages []string
	if json.Unmarshal(raw, &pages) != nil {
		return false, false
	}
	s.pdfMu.Lock()
	s.pdfCache[hash] = buildIndexedPDF(title, pages, stored)
	s.pdfMu.Unlock()
	return true, stored >= version
}

// markPDFFailed remembers that this version of the reader can't read a file. The text that
// an earlier one got from it stays.
func (s *Store) markPDFFailed(hash string, version int) {
	s.pdfMu.Lock()
	defer s.pdfMu.Unlock()
	cached := s.pdfCache[hash]
	if cached == nil {
		s.pdfCache[hash] = &indexedPDF{failed: true}
		return
	}
	kept := *cached
	kept.version = version
	s.pdfCache[hash] = &kept
	_, _ = s.db.Exec(`UPDATE vault_pdf_text SET version=? WHERE hash=?`, version, hash)
}
