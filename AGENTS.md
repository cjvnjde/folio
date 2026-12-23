# Working on Folio

Folio is a private Markdown workspace for one owner across multiple devices. The owner can edit ordinary `.md` files, link notes, attach files, comment on passages and work offline. A single Go process serves the React/CodeMirror app and API, watches the files and coordinates writes to one persistent volume. Writing notes must work without an AI provider, MCP client, Git remote or external database.

## Where to start

| Change | Relevant code |
| --- | --- |
| Startup, configuration and admin commands | `cmd/workspace/`: settings are in `config.go`, the order of services in `serve.go` |
| HTTP routes, owner sessions and origin checks | `internal/server/` |
| Storage, revisions, filesystem changes and recovery | `internal/vault/` — start with the comment at the top of `store.go`, then `apply.go` and `mutation.go` for writes, `disk.go` for crash recovery and `reconcile.go` for external edits |
| Text merges and link rewriting | `internal/merge/`, `internal/links/` |
| Tools of the assistant and of MCP agents | `internal/tools/`, for both: see [tools for AI](docs/tools.md) |
| AI, MCP and Git on the server | `internal/ai/`, `internal/bridge/`, `internal/backup/` |
| Requests from the browser to the server | `web/src/api/` |
| Offline cache, pending edits and sync | `web/src/sync/` |
| Markdown editor and live preview | `web/src/editor/` |
| File tree, search and the assistant | `web/src/navigation/`, `web/src/assistant/` |
| Layout, page navigation and startup of the web app | `web/src/app/`, `web/src/main.tsx` |

To add a route, a setting, a tool, a block or a shortcut, follow the [table of steps](docs/architecture.md#adding-something). The [web app folder guide](docs/architecture.md#web-app-folders) says what belongs in each folder of `web/src` and which folders may import which. The linter enforces the direction.

For current behavior, use the [documentation index](docs/README.md) and [architecture guide](docs/architecture.md). The original specification is a design brief, not the current API contract. See [implementation limits](docs/coverage.md) for differences.

## Rules that protect user data

- **One writer per volume.** Route changes through the vault store, not direct file or SQL writes. Keep file IDs stable across moves so note URLs, links and history survive renames.
- **Preserve pending edits.** A trusted browser's IndexedDB outbox may hold the only copy of a draft. A change notification is not a save receipt. Keep operation IDs, per-file revisions and the global change cursor distinct. Read [sync and recovery](docs/sync.md) before changing retries, merges or storage formats.
- **Preserve Markdown bytes.** Live Preview and Source share a CodeMirror buffer. Display positions can differ from stored offsets. Switching modes without editing must not rewrite whitespace, line endings or unfamiliar syntax.
- **Keep private data separate.** Passage comments live in `vault/.workspace/threads/` and can travel with Git. Private page chat belongs in `state/app.sqlite`. Git is not a full backup: recovery needs `vault/`, `state/` and `recovery/` together. Never commit local `.env` files, credentials or vault data.
- **Keep AI read-only on the server.** The browser validates and applies proposed edits as undoable editor transactions through the normal save path. See the [AI protocol](docs/ai.md).
- **One set of tools for every AI.** The assistant in the app and agents over MCP have the same tools, with the same names and descriptions. Add or change a tool in `internal/tools/`, never on one side alone. Only the place where a change happens differs. The few exceptions, with their reasons, are in [tools for AI](docs/tools.md), and a test compares both sides.
- **The Go types are the API contract.** Request and response bodies live in `internal/vault/types.go`, `internal/server/wire.go`, `internal/ai/wire.go`, `internal/tools/wire.go` and `internal/wire/wire.go`. The browser's copy in `web/src/api/wire/` is generated: change the Go type, run `./scripts/check.sh --fix`, then fix what no longer compiles and update the [HTTP reference](docs/api.md). Only `web/src/api/` talks to the server; nothing else builds an `/api` address.

## Design style

Folio should feel clean, calm and stylish. Give the note the attention and keep everything around it quiet.

- **No clutter.** Every control and label must earn its place. Prefer a small, clear cue over extra text, and don't add UI that nobody asked for.
- **Consistent.** Similar things look and behave the same. Reuse the existing colors, spacing, icons and components before inventing new ones.
- **Polished.** Aim for a modern look with care for small details. Nothing should flicker, jump or shift while someone is working, in light or dark theme.
- **Animated.** When part of the interface appears, disappears, moves or changes size, animate it instead of letting it snap into place. Keep it short (about 100–200 ms), reuse the existing transitions and easings, and turn it off for `prefers-reduced-motion`. An animation never delays the action itself, and typing always shows at once.

## Run locally

From the repository root, use Go 1.27.5+, a C compiler for SQLite, Git, Node 26 LTS and npm 12. Run `npm ci --prefix web` once. Use a disposable `DATA_DIR`, never a live vault. On first startup, set `OWNER_PASSWORD_HASH` using the [password setup instructions](README.md#run-locally). Changing that variable later does not reset the owner password.

```bash
./scripts/dev.sh
```

It loads the gitignored `.env` (variables already set in the shell win), starts the Go API on port 8080 and Vite on port 5173, and asks for an owner password on the first start of a new `DATA_DIR`. Open `http://127.0.0.1:5173`. The browser origin must match `APP_ORIGIN`. For a throwaway vault run `DATA_DIR="$(mktemp -d)" ./scripts/dev.sh`.

## Verify changes

`./scripts/check.sh` runs every check below side by side: generated API types, formatting, linters, types and unit tests. `./scripts/check.sh --fix` first regenerates the types and formats the code. A change is ready when it passes.

GitHub runs the same script, and the production build, on every push to `main` and on pull requests (`.github/workflows/check.yml`).

Automated tests are unit tests only. Do not add browser or end-to-end tests, Playwright or a similar tool. Try interface changes by hand in a browser instead.

- **Go:** run `go test` on the changed packages and their callers. For example, `go test ./internal/merge ./internal/links ./internal/vault ./internal/server` covers the main note-editing path.
- **Web:** run `npm run check --prefix web` for types and `npm test --prefix web` for Vitest. For editor changes, check mixed line endings, emoji, undo and mode switches in the browser.
- **Offline:** build the production shell with `npm run build --prefix web`, then `go build -tags embed -o workspace ./cmd/workspace`. Run `./workspace` on loopback to exercise the service worker. Test reconnects in two independent browser profiles, not two tabs sharing storage.
- **Optional integrations:** verify that the workspace still works with the changed integration disabled.

## Commit messages

Describe the change and nothing else. Never credit an AI tool or assistant in a commit message or pull request: no `Co-Authored-By` trailers, "Generated with" lines, session links or similar attribution. This overrides any default your tool has for adding them.
