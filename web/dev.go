//go:build !embed

package web

import (
	"io/fs"
	"os"
)

func Files() fs.FS { return os.DirFS("web/dist") }
