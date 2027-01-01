#!/bin/sh
# Gives the server the same spreadsheet engine as the app. Run it after an update of
# @ironcalc/wasm in web/package.json. A test fails when both differ.
set -eu
cd "$(dirname "$0")/.."
gzip -9 -n -c web/node_modules/@ironcalc/wasm/wasm_bg.wasm >internal/sheet/engine.wasm.gz
go test ./internal/sheet
