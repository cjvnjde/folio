package vault

import (
	"path"
	"slices"
	"strings"
)

var (
	textExts = strings.Fields(`
		.txt .csv .tsv .json .jsonc .jsonl .yaml .yml .xml .html .htm .md .mdx .log .rst .toml .ini .cfg .conf
		.srt .vtt .ass .ssa
		.css .scss .sass .less .js .jsx .mjs .cjs .ts .tsx .mts .cts .vue .svelte .py .pyi .rb .php .go .rs .c .h .cc
		.hh .cpp .hpp .cxx .hxx .cs .java .kt .kts .swift .m .mm .scala .sh .bash .zsh .fish .ps1 .sql .lua .r .dart
		.ex .exs .erl .hrl .hs .clj .pl .pm .jl .groovy .zig .proto .graphql .gql .diff .patch .tex .bib .ris .csl .org .mod .sum
		.sheet
	`)
	textNames = []string{"makefile", "dockerfile", "containerfile", "gemfile", "rakefile"}
)

// TextPath tells whether a file has text or code, by its name. The app shows and
// changes such files too: see textPath in web/src/vault/fileTypes.ts.
func TextPath(name string) bool {
	if ext := strings.ToLower(path.Ext(name)); ext != "" {
		return slices.Contains(textExts, ext)
	}
	return slices.Contains(textNames, strings.ToLower(path.Base(name)))
}
