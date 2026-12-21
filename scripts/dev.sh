#!/usr/bin/env bash
# Start Folio for local development: the Go API on :8080 and the Vite app on
# :5173, with settings from .env. Variables already set in the environment win
# over .env. Stop both with Ctrl+C.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
	before=$(export -p)
	set -a
	# shellcheck disable=SC1091
	source .env
	set +a
	eval "$before"
fi

export DATA_DIR="${DATA_DIR:-./data}"
export APP_ORIGIN="${APP_ORIGIN:-http://127.0.0.1:5173}"
export LISTEN_ADDR="${LISTEN_ADDR:-127.0.0.1:8080}"

# A new data directory needs the owner password once. DEV_OWNER_PASSWORD from
# .env sets it without a prompt; otherwise ask instead of failing. The password
# only applies on first start: later changes need ./workspace reset-password.
if [[ ! -e "$DATA_DIR/state/app.sqlite" ]]; then
	if [[ -n "${DEV_OWNER_PASSWORD:-}" ]]; then
		OWNER_PASSWORD_HASH="$(printf %s "$DEV_OWNER_PASSWORD" | go run ./cmd/workspace hash-password)"
		unset OWNER_PASSWORD_HASH_FILE
	elif [[ -z "${OWNER_PASSWORD_HASH:-}" && -z "${OWNER_PASSWORD_HASH_FILE:-}" ]]; then
		read -rsp "New workspace in $DATA_DIR. Choose an owner password (12+ characters): " pass
		echo
		OWNER_PASSWORD_HASH="$(printf %s "$pass" | go run ./cmd/workspace hash-password)"
		unset pass
	fi
	export OWNER_PASSWORD_HASH
fi
# The server does not need the plain password.
unset DEV_OWNER_PASSWORD

[[ -d web/node_modules ]] || npm ci --prefix web

# Build first so stopping the script stops the server itself, not just go run.
bin="$(mktemp -d)/workspace"
go build -o "$bin" ./cmd/workspace
"$bin" &
api=$!
trap 'kill "$api" 2>/dev/null; wait "$api" 2>/dev/null; rm -rf "$(dirname "$bin")"' EXIT
trap 'exit 130' INT TERM

echo "Folio: open $APP_ORIGIN (data in $DATA_DIR)"
npm run dev --prefix web -- --host 127.0.0.1 --port 5173 --strictPort
