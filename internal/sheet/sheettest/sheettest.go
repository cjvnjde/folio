// Package sheettest gives tests something that calculates sheets.
package sheettest

import (
	"os"
	"path/filepath"
	"sync"

	"folio/internal/sheet"
)

// Engine is the same for all tests of a package. Its machine code stays on the disk, because
// it takes seconds to make.
var Engine = sync.OnceValue(func() *sheet.Engine {
	folder, err := os.UserCacheDir()
	if err != nil {
		folder = os.TempDir()
	}
	return sheet.NewEngine(filepath.Join(folder, "folio-test", "sheets"))
})
