#!/usr/bin/env bash
# Check everything that has to hold before a commit: the generated API types,
# formatting, linters, types and unit tests. The checks run side by side, and
# only those that fail print their output.
#
#   ./scripts/check.sh        check
#   ./scripts/check.sh --fix  first regenerate the API types and format the code
set -euo pipefail
cd "$(dirname "$0")/.."

tygo=github.com/gzuidhof/tygo@v0.2.21
staticcheck=honnef.co/go/tools/cmd/staticcheck@v0.8.2
types=web/src/api/wire

[[ -d web/node_modules ]] || npm ci --prefix web

web() (cd web && "node_modules/.bin/$1" "${@:2}")
# The website and the screenshots follow the same style.
other_code=(--config .prettierrc.json ../site/src ../site/astro.config.mjs ../scripts/screenshots ../scripts/prototype-styles.mjs)

# Writes the browser's types for the API (see tygo.yaml).
generate() {
	go run "$tygo" generate
	web prettier --log-level warn --write src/api/wire
}

if [[ "${1:-}" == --fix ]]; then
	generate
	gofmt -w cmd internal docs/*.go web/*.go
	web oxlint --fix --quiet || true
	web prettier --log-level warn --write .
	web prettier --log-level warn --write "${other_code[@]}"
fi

logs=$(mktemp -d)
trap 'rm -rf "$logs"' EXIT

api_types() {
	cp -R "$types" "$logs/before"
	generate
	diff -r "$logs/before" "$types" && return
	echo "$types was out of date with the Go types. It is regenerated now: review and commit it."
	return 1
}
go_format() {
	local files
	files=$(gofmt -l cmd internal docs/*.go web/*.go)
	[[ -z "$files" ]] || { echo "$files"; return 1; }
}

sandbox_test() (cd sandbox && python3 -B -m unittest)

names=() pids=()
check() {
	"${@:2}" >"$logs/$1" 2>&1 &
	names+=("$1") pids+=("$!")
}

# The other checks read these files, so they come first.
echo "Checking API types"
api_types

# Compile the Go code once. With an empty cache each Go check would do it for
# itself, SQLite included, and slow down the tests that run beside it. What does
# not compile is reported by the checks.
go build ./... 2>/dev/null || true

check go-format go_format
check go-vet go vet ./...
check go-lint go run "$staticcheck" ./...
check go-test go test ./...
check sandbox-test sandbox_test
check web-format web prettier --check .
check site-format web prettier --check "${other_code[@]}"
check web-lint web oxlint
check web-types web tsc --noEmit
check web-test web vitest run

failed=0
for i in "${!names[@]}"; do
	if wait "${pids[$i]}"; then
		echo "ok    ${names[$i]}"
	else
		echo "FAIL  ${names[$i]}"
		sed 's/^/      /' "$logs/${names[$i]}"
		failed=1
	fi
done
exit "$failed"
