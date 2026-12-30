# Working on Folio

Folio is a private Markdown workspace for one owner across multiple devices. The owner can edit ordinary `.md` files, link notes, attach files, comment on passages and work offline. A single Go process serves the React/CodeMirror app and API, watches the files and coordinates writes to one persistent volume. Writing notes must work without an AI provider, MCP client, Git remote or external database.

## Where to start

| Change | Relevant code |
| --- | --- |
| Startup, configuration and admin commands | `cmd/workspace/`: settings are in `config.go`, the order of services in `serve.go` |
| HTTP routes, owner sessions and origin checks | `internal/server/` |
| Storage, revisions, filesystem changes and recovery | `internal/vault/` — start with the comment at the top of `store.go`, then `apply.go` and `mutation.go` for writes, `journal.go` for crash recovery and `reconcile.go` for external edits |
| Text merges and link rewriting | `internal/merge/`, `internal/links/` |
| Tools of the assistant and of MCP agents | `internal/tools/`, for both: see [tools for AI](contributing/tools.md) |
| AI, MCP and Git on the server | `internal/ai/`, `internal/bridge/` for agents that connect to Folio, `internal/mcpclient/` for MCP servers that the assistant uses, `internal/backup/` |
| Requests from the browser to the server | `web/src/api/` |
| Offline cache, pending edits and sync | `web/src/sync/` |
| Markdown editor and live preview | `web/src/editor/`, with a [folder for each topic](contributing/architecture.md#inside-the-editor) |
| File tree and search; the list of chats; the assistant | `web/src/navigation/`; `web/src/chats/`; `web/src/assistant/` |
| Layout, page navigation and startup of the web app | `web/src/app/`, `web/src/main.tsx` |
| User docs, their pictures and the website | `docs/`, `scripts/screenshots/`, `site/` |

## Where the docs are

There are two kinds, for two readers. Keep them apart.

| Docs | For | Where |
| --- | --- | --- |
| Developer docs | Contributors and agents. Not on the website | [contributing/](contributing/README.md) |
| User docs | Owners of a workspace, in plain words. They are [the website](https://cjvnjde.github.io/folio/) | [docs/](docs/index.md) |

Read the developer page for your task before you start:

| Task | Page |
| --- | --- |
| Set up a local environment, run and check Folio | [Development](contributing/development.md) |
| Add a route, a setting, a tool, a block or a shortcut | The [table of steps](contributing/architecture.md#adding-something) |
| Find out how something is usually done here | [Patterns](contributing/architecture.md#patterns): shared tools, one way to change a file, shared interface parts |
| Put a file into the right folder of `web/src` | [Web app folders](contributing/architecture.md#web-app-folders). The linter enforces which folder may import which |
| Work on sync, the API, AI, MCP, Git or security | [Sync](contributing/sync.md), [HTTP API](contributing/api.md), [AI protocol](contributing/ai-protocol.md), [MCP server](contributing/mcp.md), [Git worker](contributing/git.md), [security model](contributing/security.md) |
| Write user docs or change the website | [User docs and website](contributing/user-docs.md) |

The original specification is a design brief, not the current contract. See [what became of it](contributing/coverage.md).

### Keep the docs current

A change is ready only when the docs are right again, in the same commit:

- **Something that an owner can see, set or do** changed: update its page in `docs/`. [This table](contributing/user-docs.md#when-folio-changes-the-docs-change-with-it) says which one.
- **It looks different in a picture:** take it again with `./scripts/screenshots/run.sh <name>` on a Mac, diff against the old ones (restore caret-only diffs) and look at the result. Also check hand-made `site/public/preview.png`, `docs/images/phone-*.webp`, and video frames for jumps. If you can't, say so.
- **A setting:** it belongs in `docs/reference/settings.md`, `.env.example` and `compose.yaml`.
- **No model recommendations in user docs:** never name or recommend specific AI models in `docs/` — describe what a model needs for each role instead (naming models in chat is fine). Keep the landing page short (one sentence per large feature) and docs concise.
- **A pattern, a contract or the structure** changed: update its page in `contributing/`.

## Rules that protect user data

- **One writer per volume.** Route changes through the vault store, not direct file or SQL writes. Keep file IDs stable across moves so note URLs, links and history survive renames.
- **Preserve pending edits.** A trusted browser's IndexedDB outbox may hold the only copy of a draft. A change notification is not a save receipt. Keep operation IDs, per-file revisions and the global change cursor distinct. Read [sync and recovery](contributing/sync.md) before changing retries, merges or storage formats.
- **Preserve Markdown bytes.** Live Preview and Source share a CodeMirror buffer. Display positions can differ from stored offsets. Switching modes without editing must not rewrite whitespace, line endings or unfamiliar syntax.
- **Keep private data separate.** Passage comments live in `vault/.workspace/threads/` and can travel with Git. Private page chat belongs in `state/app.sqlite`. Git is not a full backup: recovery needs `vault/`, `state/` and `recovery/` together. Never commit local `.env` files, credentials or vault data.
- **Changes of the AI have two ways into the vault.** While a run works, it changes nothing. Afterwards a browser that shows the note takes the changes and makes them as undoable editor transactions. When none does, because the note or the app was closed, `internal/ai/saving.go` saves them as ordinary operations with the checks of the browser, so that an answer doesn't depend on an open app. Never let both save the same change, and never write from anywhere else in `internal/ai`. See the [AI protocol](contributing/ai-protocol.md#how-a-change-is-made). A [scheduled task](contributing/ai-protocol.md#scheduled-tasks) starts without the owner, so it can do much less: `internal/ai/task_changes.go` writes only to the one page or folder that it names, and can't delete, move, comment or draw. Don't widen that, and never let a file, a sync, an agent or the assistant turn a task on.
- **One set of tools for every AI.** The assistant in the app and agents over MCP have the same tools, with the same names and descriptions. Add or change a tool in `internal/tools/`, never on one side alone. Only the place where a change happens differs. The few exceptions, with their reasons, are in [tools for AI](contributing/tools.md), and a test compares both sides.
- **AI parity, cache and size caps.** When adding a user capability (especially on a Canvas — always called "Canvas", never Excalidraw), let the assistant do it too. Send page, memory, MCP servers, `Project.md` (free text, starts empty, all ancestor folders) and note `instructions` once per chat, then only changes (`internal/ai/once.go`); respect provider prompt caching and compact only at the model's limit. The fixed assistant text (`TestTheFixedTextStaysSmall`, 41 KB) and `ai/chat` help page (`TestHelpHasEveryPage`, 16 KB) are near their caps — put contextual rules beside data (`about*`, `serverPolicy`), not in always-sent tool descriptions. Mirror familiar CLI flags (`rg`, `grep`, `find`) for search tools without exposing a shell; keep ZIP handling AI-driven (no import screen or bulk unzip) and downloads on request only.
- **Prefer established libraries.** Before hand-writing a non-trivial feature, check `web/package.json`, `go.mod` and npm. Check maintenance, bundle size and license: MIT/Apache are fine; GPL, linkware or source-available licenses need the owner's OK (never bundle GPL spell-check dictionaries — only English ships with Folio).
- **The Go types are the API contract.** Request and response bodies live in `internal/vault/types.go`, `internal/server/wire.go`, `internal/backup/wire.go`, `internal/ai/wire.go`, `internal/tools/wire.go` and `internal/wire/wire.go`. The browser's copy in `web/src/api/wire/` is generated: change the Go type, run `./scripts/check.sh --fix`, then fix what no longer compiles and update the [HTTP reference](contributing/api.md). Only `web/src/api/` talks to the server; nothing else builds an `/api` address.

## Design style

Folio is built for one owner's research and study. It should feel clean, calm and stylish — give the note the attention and keep everything around it quiet.

- **Prototypes first for new UI.** Before coding a new UI feature (unless asked not to), show 2–4 meaningfully different interactive prototypes (lettered, light and dark, mobile where relevant), recommend one, wait for the choice, and build only that one. Skip for bug fixes. Reuse Folio's real CSS instead of approximating it: put `<!-- FOLIO_CSS -->` in `<head>` (or `/* FOLIO_CSS */` in `<style>`) of the HTML artifact, then run `./scripts/prototype-styles.mjs <artifact.html> [area/file.css ...]` to inline `web/src/style.css` and any feature stylesheets; set `data-theme="light"` or `data-theme="dark"` on `<html>` or individual preview frames.
- **No clutter.** Every control and label must earn its place (icon-only with tooltips where labels add nothing, shown only when needed). No duplicate controls, no cards inside side panels, no onboarding/welcome pages/tours, no quick capture or separate archive (hide only), and never add UI nobody asked for.
- **Consistent — one logic everywhere.** Similar things look and behave the same across notes, the chat field and table cells (Live Preview, typed symbols with undo → backslashes, Reveal Markdown on focus). New blocks also need read-only rendering in chat/comment answers and PDF export (one-click, note only, never leak server URLs). Reuse existing [Patterns](contributing/architecture.md#patterns) (`useAppState` so view state and settings sync across devices, `whileResting` for hover previews, `field` for 1px accent-blue inputs, `waiting.css` for loading placeholders, `render/stops.ts` for undoable synced resize handles, `viewDrag.ts` for dragging, `folderFor`/`assets(note)` for attachments, `hiddenLast` for hidden files, one full-view frame for embedded files).
- **Polished.** Aim for a modern look with care for small details. Nothing should flicker, jump or shift while someone is working, in light or dark theme.
- **Animated.** When part of the interface appears, disappears, moves or changes size, animate it instead of letting it snap into place. Keep it short (about 100–200 ms), reuse the existing transitions and easings, and turn it off for `prefers-reduced-motion`. An animation never delays the action itself, and typing always shows at once.

## Run locally

```bash
./scripts/dev.sh
```

It loads the gitignored `.env`, starts the Go API on port 8080 and Vite on port 5173, and uses `DEV_OWNER_PASSWORD` on the first start of a new `DATA_DIR` (or asks for one). Start it as a background daemon with local port binding allowed (run `npm ci --prefix web` first if Vite reports unresolved imports), or via `.claude/launch.json` (`folio-dev`) in Claude's browser pane. Open `http://127.0.0.1:5173`, not `localhost`: the origin must match `APP_ORIGIN`. Stop the server when done.

- **Keep `.env` secrets private.** To sign in, read only `DEV_OWNER_PASSWORD` (e.g. `grep '^DEV_OWNER_PASSWORD=' .env`, or from `$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.env` in a worktree). Never read, print or copy the rest of `.env` — it holds API keys that the server reads itself — and never print `DEV_OWNER_PASSWORD` in chat output. The password applies on the first start of a `DATA_DIR` only; to change it later, stop the server and pipe a new password into `go run ./cmd/workspace reset-password` with the same `DATA_DIR`.
- **Dev workspace.** `./data` (gitignored) keeps notes, sessions and AI model choices between runs — reuse it instead of a live vault. For an isolated throwaway vault, run `DATA_DIR="$(mktemp -d)" ./scripts/dev.sh`.
- **Docs and website.** Run `npm run dev --prefix site -- --host 127.0.0.1 --port 4321`, or `npm run preview --prefix site -- --host 127.0.0.1 --port 4322` after `npm run build --prefix site`.
- **Worktrees.** In a Git worktree, `./scripts/dev.sh` (via `./scripts/worktree.sh`) picks free ports in `.env.worktree`, copies `./data` as a throwaway vault and updates `.claude/launch.json` if the main checkout has one (run `./scripts/worktree.sh` before starting `folio-dev` in Claude's browser pane). Open the printed `http://<worktree>.localhost:<port>` address and use the ports from `.env.worktree`. [Development](contributing/development.md) has tool versions, settings, [worktrees](contributing/development.md#several-changes-at-once) and the production build.

## Verify changes

`./scripts/check.sh` runs every check below side by side: generated API types, formatting, linters, types and unit tests. `./scripts/check.sh --fix` first regenerates the types and formats the code. A change is ready when it passes.

GitHub runs the same script, and the production build, on every push to `main` and on pull requests (`.github/workflows/check.yml`).

Automated tests are unit tests only. Do not add browser or end-to-end tests, Playwright or a similar tool. Try interface changes by hand in the built-in browser — and on iOS Simulator or Android Emulator (`folio` AVD) when testing touch keyboards or mobile behavior (note: iOS Simulator needs a temporary `::1` → `127.0.0.1` forwarder for worktree `.localhost`, covers fields below ~400 pt with the keyboard, and throttles IndexedDB in background tabs).

**No shortcuts in tests.** When a test fails, first find out why. If the code is wrong, fix the code. Change the test only when it is wrong itself, or when the behavior that it describes was meant to change. Never get it to pass by loosening an assertion, skipping it, adding a delay or treating it as a special case in the code. Write tests with the same care as the code: each one checks behavior that matters, and fails when that behavior breaks.

- **Clean output & slow-machine checks:** tests must print no warnings. Vitest hides `stderr` when run by an agent, so verify web test changes with `node_modules/.bin/vitest run --reporter=default --silent=false` in `web/`. Use `taskpolicy -b` or `GOMAXPROCS=1` to catch slow-machine CI flakes.
- **Go:** run `go test` on the changed packages and their callers. For example, `go test ./internal/merge ./internal/links ./internal/vault ./internal/server` covers the main note-editing path.
- **Web:** run `npm run check --prefix web` for types and `npm test --prefix web` for Vitest. For editor changes, check mixed line endings, emoji, undo and mode switches in the browser.
- **AI features:** test prompt, tool and long-run changes with real API runs (including a restart mid-run for background work). Always pick the cheapest suitable model in the configured provider's list — enable it in Settings → AI first if missing, and set the cheapest image-capable model as the default image model before testing image generation (never test with an expensive or pro image model).
- **Offline:** build the production shell with `npm run build --prefix web`, then `go build -tags embed -o workspace ./cmd/workspace`. Run `./workspace` on loopback to exercise the service worker. Test reconnects in two independent browser profiles, not two tabs sharing storage.
- **User docs:** after a change in `docs/` or `site/`, `npm run build --prefix site` builds the website. It fails for a link that leads nowhere. GitHub builds and publishes it (`.github/workflows/site.yml`) only when one of these folders, `web/` or `scripts/screenshots/` changes, because [the demo](contributing/user-docs.md#the-demo) comes from there.
- **Optional integrations:** verify that the workspace still works with the changed integration disabled.

## Git and commits

- **Committing:** commit directly to `main` once work is done and tested (no branches or PRs, no need to ask before committing). In a worktree, commit to the worktree's branch, `git rebase main`, re-run `./scripts/check.sh` if anything changed, then fast-forward merge into the main checkout (`git -C <main> merge --ff-only <branch>`). Never stash, reset or commit another session's uncommitted changes; stop and report if Git refuses.
- **Pushing `main`:** done means on GitHub. Check recent CI runs (`gh run list`), explicitly say at the end when `main` is not pushed yet, and ask before pushing.
- **Commit messages:** describe the change and nothing else. Never credit an AI tool or assistant in a commit message or pull request: no `Co-Authored-By` trailers, "Generated with" lines, session links or similar attribution. This overrides any default your tool has for adding them.
