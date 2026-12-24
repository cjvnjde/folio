#!/usr/bin/env bash
# Takes the pictures of the user docs again, or films the video with `run.sh video`.
# Needs a Mac with Swift, because the window that shows the app is WebKit's.
# See contributing/user-docs.md.
set -euo pipefail
cd "$(dirname "$0")/../.."

tools="${TMPDIR:-/tmp}/folio-screenshot-tools"
mkdir -p "$tools"
[[ -d web/node_modules ]] || npm ci --prefix web
[[ -d site/node_modules ]] || npm ci --prefix site
npm run build --prefix web >/dev/null
go build -tags embed -o "$tools/folio" ./cmd/workspace
swiftc -O scripts/screenshots/window/*.swift -o "$tools/folio-screenshots"
script=take.mjs
if [[ ${1:-} == video ]]; then
  script=video.mjs
  shift
fi
node "scripts/screenshots/$script" "$tools/folio" "$tools/folio-screenshots" "$@"
