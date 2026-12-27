// Package pdf reads PDFs: the text of their pages, and how a page looks.
//
// PDFium does it, in a WebAssembly sandbox. A PDF can come from anywhere, so the sandbox
// sees nothing but its bytes: no files, no network, and only so much memory and time.
package pdf

import (
	"cmp"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/klippa-app/go-pdfium"
	problems "github.com/klippa-app/go-pdfium/errors"
	"github.com/klippa-app/go-pdfium/references"
	"github.com/klippa-app/go-pdfium/requests"
	"github.com/klippa-app/go-pdfium/webassembly"
	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/experimental"
)

const (
	// MaxBytes is the size of the largest file that is read.
	MaxBytes = 64 << 20

	memoryPages = 1 << 30 >> 16 // of 64 KiB each, so 1 GiB
	timeLimit   = time.Minute   // for one file
	textLimit   = 16 << 20      // of one file, in bytes
	shelfBytes  = 32 << 20      // of the texts that are kept

	// A page fits into this many pixels. Models see no more than about that.
	pictureWidth, pictureHeight, pictureQuality = 1300, 1600, 85
)

var (
	// ErrLocked is a file that needs a password.
	ErrLocked = errors.New("the PDF needs a password")
	// ErrBroken is a file that isn't a PDF, or a damaged one.
	ErrBroken = errors.New("the PDF is damaged")
	// ErrTooLarge is a file that would take too much memory or time.
	ErrTooLarge = errors.New("the PDF is too large")
	// ErrNoPage is a page that the file doesn't have.
	ErrNoPage = errors.New("the PDF has no such page")
)

// A Document is what a PDF says.
type Document struct {
	Title string
	Pages []string // the text of each, which is empty for a scan
}

// size is roughly what the document takes in memory.
func (d Document) size() int {
	size := len(d.Title)
	for _, page := range d.Pages {
		size += len(page) + 16
	}
	return size
}

// A Reader reads one PDF at a time. Between them it keeps nothing but the latest texts.
type Reader struct {
	compiled string // the folder for PDFium as machine code

	busy  chan struct{}
	mu    sync.Mutex
	texts map[[32]byte]Document
	order [][32]byte // the oldest first
	size  int
}

// NewReader keeps the machine code of PDFium in a folder. To compile it takes more than
// a second and 300 MB, and to load it 40 ms.
func NewReader(folder string) *Reader {
	return &Reader{compiled: folder, busy: make(chan struct{}, 1), texts: map[[32]byte]Document{}}
}

// Read returns the text of a PDF.
func (r *Reader) Read(ctx context.Context, data []byte) (Document, error) {
	key := sha256.Sum256(data)
	r.mu.Lock()
	doc, known := r.texts[key]
	r.mu.Unlock()
	if known {
		return doc, nil
	}
	err := r.open(ctx, data, func(in pdfium.Pdfium, file references.FPDF_DOCUMENT, pages int) error {
		tags := []string{"Title"}
		if meta, err := in.GetMetaData(&requests.GetMetaData{Document: file, Tags: &tags}); err == nil && len(meta.Tags) == 1 {
			doc.Title = strings.Join(strings.Fields(strings.ToValidUTF8(meta.Tags[0].Value, "")), " ")
		}
		size, broken := 0, 0
		for i := range pages {
			page, err := in.GetPageText(&requests.GetPageText{Page: pageOf(file, i)})
			if err != nil {
				// One broken page is no reason to lose the others.
				if broken++; broken == pages {
					return fmt.Errorf("%w: %w", ErrBroken, err)
				}
				doc.Pages = append(doc.Pages, "")
				continue
			}
			text := tidy(page.Text)
			if size += len(text); size > textLimit {
				return ErrTooLarge
			}
			doc.Pages = append(doc.Pages, text)
		}
		return nil
	})
	if err != nil {
		return Document{}, err
	}
	r.keep(key, doc)
	return doc, nil
}

// An Area is a part of a page or picture, in percent of it from the top left corner.
type Area struct{ X, Y, Width, Height float64 }

// A View is a page, or an area of it. The first page is 1.
type View struct {
	Page int
	Area Area // nothing for the whole page
}

// Draw returns what is seen as JPEG pictures. A small area gets as many pixels as a page.
func (r *Reader) Draw(ctx context.Context, data []byte, views []View) ([][]byte, error) {
	var pictures [][]byte
	err := r.open(ctx, data, func(in pdfium.Pdfium, file references.FPDF_DOCUMENT, pages int) error {
		for _, view := range views {
			if view.Page < 1 || view.Page > pages {
				return ErrNoPage
			}
			page := pageOf(file, view.Page-1)
			var crop *requests.RenderPageCrop
			if a := view.Area; a != (Area{}) {
				size, err := in.GetPageSize(&requests.GetPageSize{Page: page})
				if err != nil {
					return fmt.Errorf("%w: %w", ErrBroken, err)
				}
				crop = &requests.RenderPageCrop{
					X: a.X * size.Width / 100, Y: a.Y * size.Height / 100,
					Width: a.Width * size.Width / 100, Height: a.Height * size.Height / 100,
				}
			}
			drawn, err := in.RenderToFile(&requests.RenderToFile{
				RenderPageInPixels: &requests.RenderPageInPixels{Page: page, Width: pictureWidth, Height: pictureHeight, Crop: crop},
				OutputFormat:       requests.RenderToFileOutputFormatJPG, OutputQuality: pictureQuality,
				OutputTarget: requests.RenderToFileOutputTargetBytes,
			})
			if err != nil {
				return fmt.Errorf("%w: %w", ErrBroken, err)
			}
			pictures = append(pictures, *drawn.ImageBytes)
		}
		return nil
	})
	return pictures, err
}

func pageOf(file references.FPDF_DOCUMENT, index int) requests.Page {
	return requests.Page{ByIndex: &requests.PageByIndex{Document: file, Index: index}}
}

// open starts a new sandbox for one PDF, and ends it. So nothing is left of a file that
// tried something, and the server gets its memory back.
func (r *Reader) open(ctx context.Context, data []byte, use func(in pdfium.Pdfium, file references.FPDF_DOCUMENT, pages int) error) (err error) {
	if len(data) > MaxBytes {
		return ErrTooLarge
	}
	select {
	case r.busy <- struct{}{}:
		defer func() { <-r.busy }()
	case <-ctx.Done():
		return ctx.Err()
	}
	caller := ctx
	ctx, stop := context.WithTimeout(ctx, timeLimit)
	defer stop()
	// Once the time is over every call fails, and none says why.
	defer func() {
		if caller.Err() != nil {
			err = caller.Err()
		} else if ctx.Err() != nil {
			err = ErrTooLarge
		}
	}()

	cache := r.cache()
	defer cache.Close(context.WithoutCancel(ctx))
	pool, err := webassembly.Init(webassembly.Config{
		Context: ctx, MaxIdle: 1, MaxTotal: 1,
		FSConfig: wazero.NewFSConfig(), Stdout: io.Discard, Stderr: io.Discard,
		RuntimeConfig: wazero.NewRuntimeConfig().WithCompilationCache(cache).
			WithCoreFeatures(api.CoreFeaturesV2 | experimental.CoreFeaturesExceptionHandling).
			WithMemoryLimitPages(memoryPages).WithCloseOnContextDone(true),
	})
	if err != nil {
		return fmt.Errorf("start PDFium: %w", err)
	}
	defer pool.Close()
	in, err := pool.GetInstance(timeLimit)
	if err != nil {
		return fmt.Errorf("start PDFium: %w", err)
	}
	defer in.Close()

	file, err := in.OpenDocument(&requests.OpenDocument{File: &data})
	switch {
	case errors.Is(err, problems.ErrPassword):
		return ErrLocked
	case err != nil:
		return fmt.Errorf("%w: %w", ErrBroken, err)
	}
	count, err := in.FPDF_GetPageCount(&requests.FPDF_GetPageCount{Document: file.Document})
	if err != nil {
		return fmt.Errorf("%w: %w", ErrBroken, err)
	}
	return use(in, file.Document, count.PageCount)
}

// cache has the machine code. A new version of PDFium or of its compiler starts a new
// folder and takes away the old one.
func (r *Reader) cache() wazero.CompilationCache {
	folder := filepath.Join(r.compiled, version())
	if _, err := os.Stat(folder); err != nil {
		_ = os.RemoveAll(r.compiled)
	}
	cache, err := wazero.NewCompilationCacheWithDir(folder)
	if err != nil {
		log.Printf("pdf: %v", err)
		return wazero.NewCompilationCache()
	}
	return cache
}

var version = sync.OnceValue(func() string {
	names := []string{}
	if build, ok := debug.ReadBuildInfo(); ok {
		for _, one := range build.Deps {
			if one.Path == "github.com/klippa-app/go-pdfium" || one.Path == "github.com/tetratelabs/wazero" {
				names = append(names, one.Version)
			}
		}
	}
	return cmp.Or(strings.Join(names, "-"), "unknown")
})

func (r *Reader) keep(key [32]byte, doc Document) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, known := r.texts[key]; known {
		return
	}
	r.texts[key], r.order, r.size = doc, append(r.order, key), r.size+doc.size()
	for ; r.size > shelfBytes && len(r.order) > 1; r.order = slices.Delete(r.order, 0, 1) {
		r.size -= r.texts[r.order[0]].size()
		delete(r.texts, r.order[0])
	}
}

var (
	// PDFium writes this for the hyphen at the end of a line, together with the break.
	// It doesn't tell whether the word has one of its own, but the rest of the word
	// can: English-to-|German.
	keptHyphen = regexp.MustCompile("\x02([\\p{L}\\p{N}]+-)")
	spacesLeft = regexp.MustCompile(`[ \t]+\n`)
	emptyLines = regexp.MustCompile(`\n{3,}`)
)

func tidy(text string) string {
	text = strings.ReplaceAll(strings.ToValidUTF8(text, "�"), "\r\n", "\n")
	text = keptHyphen.ReplaceAllString(text, "-$1")
	text = strings.Map(func(r rune) rune {
		if r < ' ' && r != '\n' && r != '\t' || r == '\ufffe' || r == '\u00ad' {
			return -1
		}
		return r
	}, text)
	return strings.TrimSpace(emptyLines.ReplaceAllString(spacesLeft.ReplaceAllString(text, "\n"), "\n\n"))
}
