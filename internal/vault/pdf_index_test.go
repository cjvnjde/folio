package vault

import (
	"context"
	"errors"
	"strconv"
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

func TestSearchRanksWordsWithSigns(t *testing.T) {
	s := testStore(t, t.TempDir())
	for i, word := range []string{"node.js", "c++", "don't", "2026-12-31", "हिन्दी", "Fu\u0308\u0301lle"} {
		id := strconv.Itoa(i)
		create(t, s, "once"+id, "A"+id+".md", strings.Repeat("Other things. ", 100)+word)
		create(t, s, "topic"+id, "Z"+id+".md", "# "+word+"\n\n"+strings.Repeat(word+" is the topic. ", 10))
		if hits := s.SearchContext(t.Context(), word, ""); len(hits) != 2 || hits[0].ID != "topic"+id {
			t.Errorf("%s: a note about it is not first: %+v", word, hits)
		}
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

	// DocumentText returns cached pages without re-extracting.
	text, ok := s.DocumentText("paper1")
	if !ok || !text.IsPDF || text.Title != "FlashAttention Paper" || len(text.Sections) != 3 {
		t.Fatalf("unexpected DocumentText: ok=%v %+v", ok, text)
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

func TestTextOfAPDFThatIsDeletedWhileItIsRead(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	s.SetPDFExtractor(func(context.Context, []byte) (string, []string, error) {
		apply(t, s, op("secret", OpKindTrash, "A", 8, 1))
		if err := s.ClearTrash(); err != nil {
			t.Error(err)
		}
		return "Secret title", []string{"Secret words"}, nil
	})
	add := op("secret", OpKindAsset, "A", 7, 0)
	add.Path, add.Data = "Secret.pdf", []byte("%PDF-1.4 secret")
	apply(t, s, add)
	s.IndexPDFsNow(t.Context())
	texts := func(s *Store) (n int) {
		t.Helper()
		if err := s.DB().QueryRow(`SELECT COUNT(*) FROM vault_pdf_text`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := texts(s); n != 0 || len(s.pdfCache) != 0 {
		t.Errorf("the text of a file that was deleted for good is still there: %d, %d", n, len(s.pdfCache))
	}

	// Earlier versions left such texts behind.
	if _, err := s.DB().Exec(`INSERT INTO vault_pdf_text(hash, title, pages, updated_at) VALUES('0123', 'Secret title', '["Secret words"]', 1)`); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if n := texts(testStore(t, dir)); n != 0 {
		t.Errorf("%d texts without a file after a restart", n)
	}
}

func TestTextOfAPDFInTheTrashStays(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	read := 0
	extract := func(context.Context, []byte) (string, []string, error) {
		read++
		return "Paper", []string{"Words"}, nil
	}
	s.SetPDFExtractor(extract)
	add := op("paper", OpKindAsset, "A", 7, 0)
	add.Path, add.Data = "Paper.pdf", []byte("%PDF-1.4 paper")
	apply(t, s, add)
	s.IndexPDFsNow(t.Context())
	apply(t, s, op("paper", OpKindTrash, "A", 8, 1))
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s = testStore(t, dir)
	s.SetPDFExtractor(extract)
	apply(t, s, op("paper", OpKindRestore, "A", 9, 2))
	s.IndexPDFsNow(t.Context())
	if hits := s.SearchContext(t.Context(), "words", ""); len(hits) != 1 || read != 1 {
		t.Fatalf("restored: %+v, read %d times", hits, read)
	}
}

func TestADocumentIsReadAgainAfterItsReaderGotBetter(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	isDocument := func(p string) bool { return strings.HasSuffix(p, ".docx") }
	read := map[string]int{}
	reader := func(answer string, failure error) {
		s.SetPDFExtractor(func(context.Context, []byte) (string, []string, error) {
			read["pdf"]++
			return "Paper", []string{"Paper words"}, nil
		})
		s.SetDocumentExtractor(isDocument, func(context.Context, string, []byte) (string, []string, error) {
			read["docx"]++
			return "Report", []string{answer}, failure
		})
	}
	reader("Old words", nil)
	for i, path := range []string{"Paper.pdf", "Report.docx"} {
		id, _, _ := strings.Cut(strings.ToLower(path), ".")
		add := op(id, OpKindAsset, "A", 7+i, 0)
		add.Path, add.Data = path, []byte("bytes of "+path)
		apply(t, s, add)
	}
	s.IndexPDFsNow(t.Context())
	before, _ := s.DocumentText("report")

	// restart opens the vault with the texts that an earlier version of Folio left there.
	restart := func() {
		t.Helper()
		if _, err := s.DB().Exec(`ALTER TABLE vault_pdf_text DROP COLUMN version`); err != nil {
			t.Fatal(err)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		if s, err = Open(dir); err != nil {
			t.Fatal(err)
		}
		clear(read)
	}
	found := func(when, words string) {
		t.Helper()
		if hits := s.SearchContext(t.Context(), words, ""); len(hits) != 1 {
			t.Errorf("%s: %q finds %+v", when, words, hits)
		}
	}
	restart()
	reader("New words", nil)
	found("before it is read again", "old words")
	s.IndexPDFsNow(t.Context())
	s.IndexPDFsNow(t.Context())
	found("after it was read again", "new words")
	if read["docx"] != 1 || read["pdf"] != 0 {
		t.Errorf("read %v, want the document once and the PDF not at all", read)
	}
	if after, _ := s.DocumentText("report"); after.Hash == before.Hash {
		t.Error("the hash of the text is still the same")
	}

	// A reader that refuses the file now takes nothing away, and doesn't try for ever.
	restart()
	reader("", errors.New("damaged"))
	s.IndexPDFsNow(t.Context())
	s.IndexPDFsNow(t.Context())
	found("after it could not be read again", "new words")
	if read["docx"] != 1 {
		t.Errorf("a document that can't be read was tried %d times", read["docx"])
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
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

func TestRichDocumentIndexingAndSearch(t *testing.T) {
	s := testStore(t, t.TempDir())

	var calls atomic.Int32
	isDocument := func(p string) bool { return !strings.HasSuffix(p, ".zip") }
	s.SetDocumentExtractor(isDocument, func(_ context.Context, p string, _ []byte) (string, []string, error) {
		calls.Add(1)
		switch {
		case strings.HasSuffix(p, ".docx"):
			return "Grant Manuscript", []string{"# Overview\nWe achieved 94.2% recall.", "## Methods\nEvaluated on five folds."}, nil
		case strings.HasSuffix(p, ".xlsx"):
			return "Catalyst Study", []string{"[Sheet 1: Summary]\nTotal Yield 42.5", "[Sheet 2: Lab Data]\nCatalyst-A 18.5"}, nil
		default:
			return "Notebook", []string{"[Cell 1 — code (python)]\nPeak frequency 440.0"}, nil
		}
	})

	for i, tc := range []struct{ id, path, body string }{
		{"doc1", "Papers/Grant.docx", "fake-docx-bytes"},
		{"xls1", "Data/Lab.xlsx", "fake-xlsx-bytes"},
		{"nb1", "Code/Analysis.ipynb", "fake-ipynb-bytes"},
		{"zip1", "Code/Analysis.zip", "fake-zip-bytes"},
	} {
		op := Operation{
			Kind: OpKindAsset, OpID: "doc-" + tc.id, DeviceID: "dev", DeviceSequence: int64(i + 1),
			EntityID: tc.id, Path: tc.path,
		}
		op.Data = []byte(tc.body)
		if _, err := s.Apply(op); err != nil {
			t.Fatal(err)
		}
	}

	if st := s.SearchStats(); st.Docs != 0 || st.DocsPending != 3 {
		t.Fatalf("expected 3 pending docs before indexing, got %+v", st)
	}
	s.IndexPDFsNow(t.Context())
	if calls.Load() != 3 {
		t.Fatalf("expected 3 extractions, got %d", calls.Load())
	}
	if st := s.SearchStats(); st.Docs != 3 || st.DocsPending != 0 || st.PDFs != 0 {
		t.Fatalf("unexpected stats after indexing: %+v", st)
	}

	// Lexical search finds DOCX, XLSX, and IPYNB, with the number of the section.
	for _, tc := range []struct {
		query, wantID, wantExcerpt string
		wantPage                   int
	}{
		{"five folds", "doc1", "five folds", 2},
		{"Catalyst-A", "xls1", "Catalyst-A", 2},
		{"Peak frequency", "nb1", "Peak frequency", 1},
	} {
		hits := s.SearchContext(t.Context(), tc.query, "")
		if len(hits) != 1 || hits[0].ID != tc.wantID || hits[0].Page != tc.wantPage || !strings.Contains(hits[0].Excerpt, tc.wantExcerpt) {
			t.Fatalf("query %q: got %+v", tc.query, hits)
		}
	}

	// DocumentText exposes cached sections for semantic indexing.
	text, ok := s.DocumentText("doc1")
	if !ok || text.IsPDF || text.Title != "Grant Manuscript" || len(text.Sections) != 2 {
		t.Fatalf("unexpected DocumentText: ok=%v %+v", ok, text)
	}

	// Trashing and clearing trash removes document cache entries.
	if _, err := s.Apply(Operation{Kind: OpKindTrash, OpID: "trash-doc1", DeviceID: "dev", DeviceSequence: 5, EntityID: "doc1", BaseRevision: 1}); err != nil {
		t.Fatal(err)
	}
	if hits := s.SearchContext(t.Context(), "five folds", ""); len(hits) != 0 {
		t.Fatalf("expected trashed doc excluded, got %+v", hits)
	}
	if err := s.ClearTrash(); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.DocumentText("doc1"); ok {
		t.Fatal("purged document still returned by DocumentText")
	}
}

func TestTheTextOfDocumentsIsKeptOverARestart(t *testing.T) {
	dir := t.TempDir()
	read := func(calls *int) *Store {
		s, err := Open(dir)
		if err != nil {
			t.Fatal(err)
		}
		s.SetDocumentExtractor(func(p string) bool { return strings.HasSuffix(p, ".docx") }, func(context.Context, string, []byte) (string, []string, error) {
			*calls++
			return "Grant", []string{"Evaluated on five folds."}, nil
		})
		return s
	}
	calls := 0
	s := read(&calls)
	if _, err := s.Apply(Operation{Kind: OpKindAsset, OpID: "a", DeviceID: "dev", DeviceSequence: 1, EntityID: "doc1", Path: "Grant.docx", Data: []byte("docx")}); err != nil {
		t.Fatal(err)
	}
	s.IndexPDFsNow(t.Context())
	s.Close()
	s = read(&calls)
	defer s.Close()
	if hits := s.SearchContext(t.Context(), "five folds", ""); len(hits) != 1 || calls != 1 {
		t.Errorf("%d hits after %d readings", len(hits), calls)
	}
}

func TestAcademicPlainTextPaths(t *testing.T) {
	for _, name := range []string{"refs.bib", "Refs/export.RIS", "styles/nature.csl", "notes/plan.org"} {
		if !TextPath(name) {
			t.Errorf("expected TextPath(%q) = true", name)
		}
	}
	for _, name := range []string{"study.ipynb", "paper.docx", "data.xlsx", "deck.pptx", "book.epub"} {
		if TextPath(name) {
			t.Errorf("expected TextPath(%q) = false", name)
		}
	}
}
