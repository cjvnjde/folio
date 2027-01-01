package document

import (
	"archive/zip"
	"bytes"
	"errors"
	"io"
	"net/url"
	"path"
	"strings"
)

// ole2Magic is the Compound File Binary Format signature used by password-encrypted
// OOXML files (.docx/.xlsx/.pptx) as well as legacy binary Office formats.
var ole2Magic = []byte{0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1}

// safeZip wraps a ZIP archive with strict entry-count and cumulative decompressed-byte caps.
// It never trusts ZIP header sizes and always bounds reads via io.LimitReader.
type safeZip struct {
	files    map[string]*zip.File
	lower    map[string]*zip.File
	names    []string
	unpacked int64
}

func openSafeZip(data []byte) (*safeZip, error) {
	if len(data) > MaxBytes {
		return nil, ErrTooLarge
	}
	return safeZipOf(bytes.NewReader(data), int64(len(data)))
}

func safeZipOf(file io.ReaderAt, size int64) (*safeZip, error) {
	magic := make([]byte, len(ole2Magic))
	if n, _ := file.ReadAt(magic, 0); n == len(magic) && bytes.Equal(magic, ole2Magic) {
		return nil, ErrLocked
	}
	r, err := zip.NewReader(file, size)
	if err != nil && !errors.Is(err, zip.ErrInsecurePath) {
		return nil, ErrBroken
	}
	if len(r.File) > maxZipEntries {
		return nil, ErrTooLarge
	}
	z := &safeZip{
		files: make(map[string]*zip.File, len(r.File)),
		lower: make(map[string]*zip.File, len(r.File)),
		names: make([]string, 0, len(r.File)),
	}
	for _, f := range r.File {
		if f.FileInfo().IsDir() || strings.HasSuffix(f.Name, `\`) {
			continue
		}
		name := cleanZipPath(f.Name)
		if name == "" {
			continue
		}
		if _, exists := z.files[name]; !exists {
			z.files[name] = f
			z.names = append(z.names, name)
		}
		low := strings.ToLower(name)
		if _, exists := z.lower[low]; !exists {
			z.lower[low] = f
		}
	}
	return z, nil
}

func cleanZipPath(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	name = path.Clean("/" + name)
	return strings.TrimPrefix(name, "/")
}

// resolveRelPath resolves a relative or root-relative target path inside an archive.
func resolveRelPath(baseDir, target string) string {
	target, _, _ = strings.Cut(target, "#")
	target, _, _ = strings.Cut(target, "?")
	if unescaped, err := url.PathUnescape(target); err == nil {
		target = unescaped
	}
	target = strings.ReplaceAll(target, `\`, "/")
	if strings.HasPrefix(target, "/") {
		return cleanZipPath(target)
	}
	if baseDir == "" || baseDir == "." {
		return cleanZipPath(target)
	}
	return cleanZipPath(baseDir + "/" + target)
}

func (z *safeZip) lookup(name string) (*zip.File, bool) {
	cleaned := cleanZipPath(name)
	if f, ok := z.files[cleaned]; ok {
		return f, true
	}
	f, ok := z.lower[strings.ToLower(cleaned)]
	return f, ok
}

func (z *safeZip) has(name string) bool {
	_, ok := z.lookup(name)
	return ok
}

// read reads an archive entry with strict per-entry and cumulative decompression bounds.
func (z *safeZip) read(name string) ([]byte, error) {
	f, ok := z.lookup(name)
	if !ok {
		return nil, errMissingEntry
	}
	return z.readFile(f)
}

var errMissingEntry = errors.New("missing archive entry")

func (z *safeZip) readFile(f *zip.File) ([]byte, error) {
	if f.Flags&1 != 0 {
		return nil, ErrLocked
	}
	remaining := maxUnpackedBytes - z.unpacked
	if remaining <= 0 {
		return nil, ErrTooLarge
	}
	limit := min(int64(maxEntryBytes), remaining)
	rc, err := f.Open()
	if err != nil {
		if errors.Is(err, zip.ErrAlgorithm) {
			return nil, ErrBroken
		}
		return nil, ErrBroken
	}
	defer rc.Close()
	data, err := io.ReadAll(io.LimitReader(rc, limit+1))
	if err != nil {
		return nil, ErrBroken
	}
	if int64(len(data)) > limit {
		return nil, ErrTooLarge
	}
	z.unpacked += int64(len(data))
	return data, nil
}
