# Working on Folio

Folio is a private Markdown workspace for one owner across devices (`.md` files, links, attachments, passage comments, offline sync). A single Go process serves the React/CodeMirror app and API, watches files and coordinates writes to one persistent volume. Writing notes must work without an AI provider, MCP client, Git remote or external database.

## Map and docs

| Area | Code |
| --- | --- |
| Startup, settings, CLI | `cmd/workspace/` (`config.go`, `serve.go`) |
| HTTP routes, sessions, origin checks | `internal/server/` |
| Storage, revisions, FS watch, recovery | `internal/vault/` (`store.go` header, `apply.go`, `mutation.go`, `journal.go`, `reconcile.go`) |
| Merges, links, Markdown, sheets | `internal/merge/`, `internal/links/`, `internal/markup/`, `internal/sheet/` |
| AI tools, Office files and e-books, Python | `internal/tools/` ([tools for AI](contributing/tools.md)), `internal/document/`, `internal/sandbox/` with its server in `sandbox/` |
| AI, MCP, Git | `internal/ai/`, `internal/bridge/` (incoming MCP), `internal/mcpclient/` (assistant MCP), `internal/backup/` |
| Browser API, offline sync | `web/src/api/`, `web/src/sync/` |
| Editor, layout, startup | `web/src/editor/` ([topics](contributing/architecture.md#inside-the-editor)), `web/src/app/`, `web/src/main.tsx` |
| Navigation, chats, assistant | `web/src/navigation/`, `web/src/chats/`, `web/src/assistant/` |
| User docs, screenshots, website | `docs/`, `scripts/screenshots/`, `site/` |

Keep developer docs ([contributing/](contributing/README.md), internal) and user docs ([docs/](docs/index.md), published website) separate. The original spec is historical — see [coverage.md](contributing/coverage.md). Read the relevant developer doc before starting:

- **Setup, worktrees, builds:** [Development](contributing/development.md)
- **Adding a route/setting/tool/block/shortcut, conventions, `web/src` import rules (linted):** [Adding something](contributing/architecture.md#adding-something), [Patterns](contributing/architecture.md#patterns), [Web app folders](contributing/architecture.md#web-app-folders)
- **Subsystems:** [Sync](contributing/sync.md), [HTTP API](contributing/api.md), [AI protocol](contributing/ai-protocol.md), [Tools](contributing/tools.md), [MCP](contributing/mcp.md), [Git](contributing/git.md), [Security](contributing/security.md), [User docs](contributing/user-docs.md)

### Keep docs current (same commit)

- **Owner-visible changes:** update `docs/` ([mapping table](contributing/user-docs.md#when-folio-changes-the-docs-change-with-it)) and run `npm run build --prefix site` to catch broken links (`.github/workflows/site.yml` publishes on `docs/`, `site/`, `web/` or `scripts/screenshots/` changes).
- **Visual changes:** re-shoot with `./scripts/screenshots/run.sh <name>` (Mac), diff against old images (restore caret-only diffs) and inspect results. Also check hand-made `site/public/preview.png`, `docs/images/phone-*.webp` and video frames for jumps. Say so if you can't.
- **Settings:** update `docs/reference/settings.md`, `.env.example` and `compose.yaml`.
- **User-doc style:** never name or recommend specific AI models in `docs/` (describe what each role needs instead; naming in chat is fine). Keep the landing page to one sentence per large feature and docs concise.
- **Architecture/contracts/patterns:** update `contributing/`.

## Rules that protect user data

- **One writer per volume.** Route all changes through the vault store — never direct file or SQL writes. Keep file IDs stable across moves so URLs, links and history survive renames.
- **Preserve pending edits.** A trusted browser's IndexedDB outbox may hold the only copy of a draft. Change notifications are not save receipts. Keep operation IDs, per-file revisions and the global change cursor distinct; read [sync.md](contributing/sync.md) before touching retries, merges or storage formats.
- **Preserve Markdown bytes.** Live Preview and Source share one CodeMirror buffer; display positions can differ from stored offsets. Switching modes without editing must not alter whitespace, line endings or unfamiliar syntax.
- **Keep private data separate.** Passage comments live in `vault/.workspace/threads/` (Git-portable); private page chat lives in `state/app.sqlite`. Recovery needs `vault/`, `state/` and `recovery/` together. Never commit `.env`, credentials or vault data.
- **AI vault writes.** Runs change nothing while executing; afterward an open browser applies undoable editor transactions, or else `internal/ai/saving.go` saves with browser checks. Never let both save the same change, and never write elsewhere in `internal/ai` ([AI protocol](contributing/ai-protocol.md#how-a-change-is-made)). [Scheduled tasks](contributing/ai-protocol.md#scheduled-tasks) write only via `internal/ai/task_changes.go` to their named page/folder (no delete, move, comment or draw; never enabled by a file, sync, agent or assistant).
- **Shared AI tools, parity and size caps.** Define assistant and MCP tools once in `internal/tools/` ([exceptions](contributing/tools.md), enforced by test). Give the assistant parity with new user capabilities (especially Canvas — always "Canvas", never Excalidraw). Send page, memory, MCP servers, `Project.md` (free text, empty by default, all ancestor folders) and note `instructions` once per chat, then diffs (`internal/ai/once.go`); respect prompt caching and compact only at the model's limit. `TestTheFixedTextStaysSmall` (43 KB) and `TestHelpHasEveryPage` (16 KB) are near their caps — put contextual rules beside data (`about*`, `serverPolicy`), not in always-sent tool descriptions. Mirror CLI flags (`rg`, `grep`, `find`) for search without exposing a shell; keep ZIP handling AI-driven (no import screen/bulk unzip) and downloads on request only.
- **Prefer established libraries.** Check `web/package.json`, `go.mod` and npm before hand-rolling non-trivial features (check maintenance, bundle size and license: MIT/Apache OK; GPL, linkware or source-available need owner OK; never bundle GPL spell-check dictionaries — English only).
- **Go types are the API contract.** Wire types live in `internal/vault/types.go` and `internal/{server,backup,ai,tools,wire}/wire.go`. After editing Go types, run `./scripts/check.sh --fix` to regenerate `web/src/api/wire/`, fix compile errors and update [api.md](contributing/api.md). Only `web/src/api/` talks to `/api`.

## Design style

Clean, calm and stylish — give the note attention and keep everything around it quiet.

- **Prototypes first for new UI.** Before coding a new UI feature (unless asked not to), show 2–4 meaningfully different interactive prototypes (lettered, light and dark, mobile where relevant), recommend one, wait for the choice, and build only that one. Skip for bug fixes. Reuse Folio's real CSS: put `<!-- FOLIO_CSS -->` in `<head>` (or `/* FOLIO_CSS */` in `<style>`) of the HTML artifact, run `./scripts/prototype-styles.mjs <artifact.html> [area/file.css ...]`, and set `data-theme="light"` or `"dark"` on `<html>` or individual preview frames.
- **No clutter.** Every control and label must earn its place (icon-only with tooltips where labels add nothing, shown only when needed). No duplicate controls, no cards in side panels, no onboarding/welcome/tours, no quick capture or separate archive (hide only), and never add unrequested UI.
- **One logic everywhere.** Match behavior across notes, chat input and table cells (Live Preview, typed symbols with undo → backslashes, Reveal Markdown on focus). New blocks also need read-only rendering in chat/comment answers and PDF export (one-click, note only, never leak server URLs). Reuse [Patterns](contributing/architecture.md#patterns): `useAppState` (cross-device sync), `whileResting`, `field` (1px accent-blue inputs), `waiting.css`, `render/stops.ts`, `viewDrag.ts`, `folderFor`/`assets(note)`, `hiddenLast`, one full-view frame for embedded files.
- **Polished and animated.** No flicker, jump or layout shift in light or dark. Animate appear/disappear/move/resize (~100–200 ms, existing transitions/easings, off for `prefers-reduced-motion`). Animations never delay actions; typing shows immediately.

## Run locally

Run `./scripts/dev.sh` as a background daemon with port binding allowed (run `npm ci --prefix web` if Vite misses imports; or use `.claude/launch.json` `folio-dev`). Open `http://127.0.0.1:5173` (not `localhost` — must match `APP_ORIGIN`). Stop the server when done. Reuse `./data` (gitignored) rather than a live vault, or `DATA_DIR="$(mktemp -d)" ./scripts/dev.sh` for a throwaway vault.

- **Worktrees and site.** In a worktree, `./scripts/worktree.sh` (called by `dev.sh`; run it before `folio-dev`) writes free ports to `.env.worktree`, copies `./data` and updates `.claude/launch.json`; open the printed `http://<worktree>.localhost:<port>`. Preview the website with `npm run dev --prefix site -- --host 127.0.0.1 --port 4321` (or `preview` on `4322` after `build`). See [development.md](contributing/development.md) for details.

### Secrets and testing keys (`.env`)

We use `.env` (gitignored) to share AI provider API keys, MCP server URLs/tokens, search keys, `DEV_OWNER_PASSWORD`, and other sensitive config needed for local development and testing.

- **Read `.env` when testing.** Whenever you need keys, tokens, MCP credentials, or the dev password to test or configure something, read `.env` directly and use them (`./scripts/dev.sh` also loads `.env` automatically). In a worktree, read the main checkout's `.env` at `$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.env` unless the worktree has its own.
- **Keep secrets out of chat and Git.** Never print secret values in chat, and never commit `.env` or copy secrets into tracked files.
- **Dev password behavior.** `DEV_OWNER_PASSWORD` applies only on the first start of a `DATA_DIR`; to change it later, stop the server and pipe a new password into `go run ./cmd/workspace reset-password` with the same `DATA_DIR`.

## Verify changes

Run `./scripts/check.sh` (or `--fix` to regenerate types and format) — the same checks as `.github/workflows/check.yml`. For faster loops: `go test <pkgs>`, `npm run check --prefix web`, `npm test --prefix web`.

- **Unit tests only.** Do not add Playwright, browser or E2E tests. Test UI manually in the built-in browser — and on iOS Simulator or Android Emulator (`folio` AVD) for touch/mobile (iOS Simulator needs a temporary `::1` → `127.0.0.1` forwarder for worktree `.localhost`, covers fields below ~400 pt with the keyboard, and throttles IndexedDB in background tabs).
- **No shortcuts in tests.** Diagnose failures and fix the code; change a test only if the test or intended behavior changed. Never loosen assertions, skip, add delays or special-case. Tests must emit no warnings (`node_modules/.bin/vitest run --reporter=default --silent=false` in `web/`). Use `taskpolicy -b` or `GOMAXPROCS=1` to catch slow-machine CI flakes.
- **Targeted manual checks:**
  - *Editor:* mixed line endings, emoji, undo and mode switches in browser.
  - *AI:* real API runs (including mid-run restart for background work). Always pick the cheapest suitable configured model (enable in Settings → AI if missing) and set the cheapest image model as default before testing image generation.
  - *Offline:* `npm run build --prefix web && go build -tags embed -o workspace ./cmd/workspace`, run `./workspace` on loopback, and test reconnects across two independent browser profiles.
  - *Optional integrations:* verify the workspace still works with the integration disabled.

## Git and commits

- **Committing:** commit directly to `main` once tested (no branches/PRs, no need to ask). In a worktree: commit to the branch, `git rebase main`, re-run `./scripts/check.sh` if anything changed, then `git -C <main> merge --ff-only <branch>`. Never stash, reset or commit another session's uncommitted changes; stop and report if Git refuses.
- **Pushing `main`:** check `gh run list`, explicitly note when `main` is not pushed yet, and ask before pushing.
- **Commit messages:** describe only the change; never add AI attribution (`Co-Authored-By`, "Generated with", session links, etc.).
