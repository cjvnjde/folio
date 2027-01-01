#!/usr/bin/env bash
# Prepare this Git worktree so that its Folio runs beside the one of the main
# checkout and those of other worktrees. It gets
#
#   - an address and ports of its own, in .env.worktree. The name in the address
#     keeps sign-ins apart: browsers share cookies between ports, not names.
#   - a copy of the main checkout's ./data
#
# scripts/dev.sh runs this. What is there already stays: delete .env.worktree or
# ./data to get a new one.
set -euo pipefail
cd "$(dirname "$0")/.."

[[ -f .git ]] || { echo "This is the main checkout, not a worktree: nothing to prepare."; exit 0; }
main=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")

in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Prints the .env.worktree of every worktree.
taken() {
	git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r dir; do
		cat "$dir/.env.worktree" 2>/dev/null || true
	done
}

if [[ ! -f .env.worktree ]]; then
	others=$(taken)
	# Ten apart, for the ports of the website, which are next to each other.
	shift=10
	while grep -q "^PORT_SHIFT=$shift\$" <<<"$others" || in_use $((5173 + shift)) || in_use $((8080 + shift)); do
		shift=$((shift + 10))
	done
	name=$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cs 'a-z0-9' '-' | cut -c1-63 | sed 's/^-*//; s/-*$//')
	cat >.env.worktree <<-END
		# Written by scripts/worktree.sh. These win over .env and the environment.
		PORT_SHIFT=$shift
		WEB_PORT=$((5173 + shift))
		LISTEN_ADDR=127.0.0.1:$((8080 + shift))
		APP_ORIGIN=http://${name:-worktree}.localhost:$((5173 + shift))
		# The repository in .env is for the notes of the main checkout.
		GIT_MODE=local
	END
fi
# shellcheck disable=SC1091
source .env.worktree

# The copy of the database comes first and gets its name last. Folio takes what
# changed in the main checkout since then for edits made while it was off, and
# after an interruption this starts over.
if [[ -f "$main/data/state/app.sqlite" && ! -e data/state/app.sqlite ]]; then
	if command -v sqlite3 >/dev/null; then
		echo "Copying the notes in $main/data"
		(
			umask 077
			mkdir -p data/state
			rm -f data/state/copy.sqlite*
			sqlite3 "$main/data/state/app.sqlite" ".backup data/state/copy.sqlite"
			# Without a write-ahead log the copy is one file, safe to rename. With
			# another ID no browser takes it for a vault that it knows. The approval to
			# push to a repository and the devices that get notifications stay behind. So
			# do the scheduled tasks that are on, what the assistant works on, and the batch
			# job of the search by meaning: with both copies running, each would be done and
			# paid for twice, and one copy could cancel the job of the other.
			sqlite3 data/state/copy.sqlite "PRAGMA journal_mode = DELETE" \
				"UPDATE folio_owner SET vault = lower(hex(randomblob(32)))" \
				"DROP TABLE IF EXISTS git_remote" "DROP TABLE IF EXISTS folio_push_devices" \
				"DROP TABLE IF EXISTS ai_tasks" "DROP TABLE IF EXISTS ai_tasks_made" \
				"DROP TABLE IF EXISTS ai_runs" "DROP TABLE IF EXISTS ai_steps" \
				"DROP TABLE IF EXISTS ai_added" "DROP TABLE IF EXISTS ai_next" \
				"DROP TABLE IF EXISTS ai_search_batch_jobs" >/dev/null
			# An index that isn't complete waits for a click in the settings. Older copies
			# have no column for that.
			sqlite3 data/state/copy.sqlite \
				"UPDATE ai_search_settings SET semantic_paused = 1" 2>/dev/null || true
			cp -Rf "$main/data/vault" "$main/data/recovery" data/
			mv data/state/copy.sqlite data/state/app.sqlite
			rm -f data/state/copy.sqlite-*
		)
	else
		echo "Without sqlite3 the notes of the main checkout can't be copied: this worktree starts empty."
	fi
fi

# The dev servers of Claude's browser pane, on the ports of this worktree.
if [[ -f "$main/.claude/launch.json" ]]; then
	mkdir -p .claude
	node - "$main/.claude/launch.json" .claude/launch.json "$PORT_SHIFT" "$APP_ORIGIN" <<-'END'
		const { readFileSync, writeFileSync } = require('node:fs')
		const [from, to, shift, origin] = process.argv.slice(2)
		const launch = JSON.parse(readFileSync(from, 'utf8'))
		for (const server of launch.configurations) {
		  const old = String(server.port)
		  server.port += Number(shift)
		  server.autoPort = false // the address has to match the port
		  server.runtimeArgs = server.runtimeArgs?.map((arg) => (arg === old ? String(server.port) : arg))
		  server.url = old === '5173' ? origin : server.url?.replace(`:${old}`, `:${server.port}`)
		}
		writeFileSync(to, JSON.stringify(launch, null, 2) + '\n')
	END
fi

echo "This worktree: $APP_ORIGIN"
