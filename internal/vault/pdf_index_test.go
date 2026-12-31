package vault

import (
	"context"
	"strings"
	"sync/atomic"
	"testing"
)

func TestSearchBM25RanksTitleAndShortNoteAboveLongBody(t *testing.T) {
	s := testStore(t, t.TempDir())
	filler := strings.Repeat("background discussion without the keyword here. ", 120)
	create(t, s, "long", "A_Long_Archive.md", filler+"This mentions attention once.")
	create(t, s, "focused", "Z_Attention_Guide.md", "# Attention\n\nFocused notes on attention mechanisms.")
	hits := s.SearchContext(t.Context(), "attention", "")
	if len(hits) != 2 {
		t.Fatalf("expected 2 hits, got %+v", hits)
	}
	if hits[0].ID != "focused" {
		t.Fatalf("expected title/heading match first despite alphabetical path, got %+v", hits)
	}
}

func TestSearchBM25SupportsUkrainianMultilingual(t *testing.T) {
	s := testStore(t, t.TempDir())
	filler := strings.Repeat("звичайний текст для обсягу документа. ", 80)
	create(t, s, "long", "А_Архів.md", filler+"Згадка про трансформери.")
	create(t, s, "titled", "Я_Трансформери.md", "# Трансформери\n\nМеханізм уваги в нейромережах.")
	hits := s.SearchContext(t.Context(), "трансформери", "")
	if len(hits) != 2 || hits[0].ID != "titled" {
		t.Fatalf("expected Ukrainian titled note first, got %+v", hits)
	}
}

func TestPDFIndexingAndSearch(t *testing.T) {
	dir := t.TempDir()
	s := testStore(t, dir)

	var calls atomic.Int32
	s.SetPDFExtractor(func(_ context.Context, data []byte) (string, []string, error) {
		calls.Add(1)
		return "FlashAttention Paper", []string{
			"Introduction to fast transformers.",
			"Memory hierarchy optimization for HBM reads and SRAM tiling.",
			"Experimental benchmarks on sequence length.",
		}, nil
	})

	op := Operation{
		Kind: OpKindAsset, OpID: "pdf-1", DeviceID: "dev", DeviceSequence: 1,
		EntityID: "paper1", Path: "Papers/FlashAttention.pdf",
	}
	op.Data = []byte("%PDF-1.4 fake bytes")
	if _, err := s.Apply(op); err != nil {
		t.Fatal(err)
	}

	s.IndexPDFsNow(t.Context())
	if calls.Load() != 1 {
		t.Fatalf("expected 1 extraction call, got %d", calls.Load())
	}

	// Second call skips already-cached hash.
	s.IndexPDFsNow(t.Context())
	if calls.Load() != 1 {
		t.Fatalf("expected cached extraction to be reused, got %d calls", calls.Load())
	}

	// Search finds matching page and excerpt.
	hits := s.SearchContext(t.Context(), "SRAM tiling", "")
	if len(hits) != 1 {
		t.Fatalf("expected 1 PDF hit, got %+v", hits)
	}
	if hits[0].ID != "paper1" || hits[0].Page != 2 || !strings.Contains(hits[0].Excerpt, "SRAM tiling") {
		t.Fatalf("unexpected PDF hit: %+v", hits[0])
	}

	// Cross-page multi-word match surfaces the best page.
	cross := s.SearchContext(t.Context(), "FlashAttention benchmarks", "")
	if len(cross) != 1 || cross[0].ID != "paper1" || cross[0].Page != 3 {
		t.Fatalf("expected cross-page match on page 3, got %+v", cross)
	}

	// Find (AI/MCP search) also surfaces the PDF hit with page number.
	found := s.Find(t.Context(), "SRAM tiling", "Papers", "")
	if len(found) != 1 || found[0].ID != "paper1" || found[0].Page != 2 {
		t.Fatalf("expected Find to return PDF hit on page 2, got %+v", found)
	}

	// Stats reflect the indexed PDF.
	stats := s.SearchStats()
	if stats.PDFs != 1 || stats.PDFPages != 3 || stats.PDFPending != 0 {
		t.Fatalf("unexpected stats: %+v", stats)
	}

	// PDFPages returns cached pages without re-extracting.
	title, pages, ok := s.PDFPages("paper1")
	if !ok || title != "FlashAttention Paper" || len(pages) != 3 {
		t.Fatalf("unexpected PDFPages: ok=%v title=%q pages=%d", ok, title, len(pages))
	}

	// Trashing the PDF removes it from search results.
	trash := Operation{
		Kind: OpKindTrash, OpID: "trash-1", DeviceID: "dev", DeviceSequence: 2,
		EntityID: "paper1", BaseRevision: 1,
	}
	if _, err := s.Apply(trash); err != nil {
		t.Fatal(err)
	}
	if hits := s.SearchContext(t.Context(), "SRAM tiling", ""); len(hits) != 0 {
		t.Fatalf("expected trashed PDF to be excluded, got %+v", hits)
	}

	// Permanently deleting the PDF removes its extracted text from vault_pdf_text and cache.
	if err := s.ClearTrash(); err != nil {
		t.Fatal(err)
	}
	var rows int
	if err := s.DB().QueryRow(`SELECT COUNT(*) FROM vault_pdf_text`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("permanently deleted PDF text remained in vault_pdf_text: rows=%d err=%v", rows, err)
	}
	s.pdfMu.RLock()
	cached := len(s.pdfCache)
	s.pdfMu.RUnlock()
	if cached != 0 {
		t.Fatalf("permanently deleted PDF remained in pdfCache: %d", cached)
	}
}

func TestWatchPDFIndexNotifiesOnExtraction(t *testing.T) {
	s := testStore(t, t.TempDir())
	s.SetPDFExtractor(func(_ context.Context, _ []byte) (string, []string, error) {
		return "New PDF", []string{"Extracted content"}, nil
	})
	ch, stop := s.WatchPDFIndex()
	defer stop()

	op := Operation{
		Kind: OpKindAsset, OpID: "pdf-watch-1", DeviceID: "dev", DeviceSequence: 1,
		EntityID: "pdfw", Path: "Papers/Watch.pdf", Data: []byte("%PDF-1.4 watch"),
	}
	if _, err := s.Apply(op); err != nil {
		t.Fatal(err)
	}
	s.IndexPDFsNow(t.Context())
	select {
	case <-ch:
	default:
		t.Fatal("expected WatchPDFIndex notification after PDF extraction")
	}
}
