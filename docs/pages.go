// Package docs builds the user docs into the server, so that an AI can answer
// questions about the version of Folio that is running, also without internet.
// The tool that reads them is in internal/tools/help.go.
package docs

import "embed"

// Pages are all pages but index.md, which only leads to the others. The names
// are those in this folder, such as write/tables.md.
//
//go:embed */*.md
var Pages embed.FS
