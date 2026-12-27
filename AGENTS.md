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
- **It looks different in a picture:** take it again with `./scripts/screenshots/run.sh <name>` on a Mac, and look at the result. If you can't, say so.
- **A setting:** it belongs in `docs/reference/settings.md`, `.env.example` and `compose.yaml`.
- **A pattern, a contract or the structure** changed: update its page in `contributing/`.

## Rules that protect user data

- **One writer per volume.** Route changes through the vault store, not direct file or SQL writes. Keep file IDs stable across moves so note URLs, links and history survive renames.
- **Preserve pending edits.** A trusted browser's IndexedDB outbox may hold the only copy of a draft. A change notification is not a save receipt. Keep operation IDs, per-file revisions and the global change cursor distinct. Read [sync and recovery](contributing/sync.md) before changing retries, merges or storage formats.
- **Preserve Markdown bytes.** Live Preview and Source share a CodeMirror buffer. Display positions can differ from stored offsets. Switching modes without editing must not rewrite whitespace, line endings or unfamiliar syntax.
- **Keep private data separate.** Passage comments live in `vault/.workspace/threads/` and can travel with Git. Private page chat belongs in `state/app.sqlite`. Git is not a full backup: recovery needs `vault/`, `state/` and `recovery/` together. Never commit local `.env` files, credentials or vault data.
- **Changes of the AI have two ways into the vault.** While a run works, it changes nothing. Afterwards a browser that shows the note takes the changes and makes them as undoable editor transactions. When none does, because the note or the app was closed, `internal/ai/saving.go` saves them as ordinary operations with the checks of the browser, so that an answer doesn't depend on an open app. Never let both save the same change, and never write from anywhere else in `internal/ai`. See the [AI protocol](contributing/ai-protocol.md#how-a-change-is-made). A [scheduled task](contributing/ai-protocol.md#scheduled-tasks) starts without the owner, so it can do much less: `internal/ai/task_changes.go` writes only to the one page or folder that it names, and can't delete, move, comment or draw. Don't widen that, and never let a file, a sync, an agent or the assistant turn a task on.
- **One set of tools for every AI.** The assistant in the app and agents over MCP have the same tools, with the same names and descriptions. Add or change a tool in `internal/tools/`, never on one side alone. Only the place where a change happens differs. The few exceptions, with their reasons, are in [tools for AI](contributing/tools.md), and a test compares both sides.
- **The Go types are the API contract.** Request and response bodies live in `internal/vault/types.go`, `internal/server/wire.go`, `internal/backup/wire.go`, `internal/ai/wire.go`, `internal/tools/wire.go` and `internal/wire/wire.go`. The browser's copy in `web/src/api/wire/` is generated: change the Go type, run `./scripts/check.sh --fix`, then fix what no longer compiles and update the [HTTP reference](contributing/api.md). Only `web/src/api/` talks to the server; nothing else builds an `/api` address.

## Design style

Folio should feel clean, calm and stylish. Give the note the attention and keep everything around it quiet.

- **No clutter.** Every control and label must earn its place. Prefer a small, clear cue over extra text, and don't add UI that nobody asked for.
- **Consistent.** Similar things look and behave the same. Reuse the existing colors, spacing, icons and components before inventing new ones.
- **Polished.** Aim for a modern look with care for small details. Nothing should flicker, jump or shift while someone is working, in light or dark theme.
- **Animated.** When part of the interface appears, disappears, moves or changes size, animate it instead of letting it snap into place. Keep it short (about 100–200 ms), reuse the existing transitions and easings, and turn it off for `prefers-reduced-motion`. An animation never delays the action itself, and typing always shows at once.

## Run locally

```bash
./scripts/dev.sh
```

It loads the gitignored `.env`, starts the Go API on port 8080 and Vite on port 5173, and asks for an owner password on the first start of a new `DATA_DIR`. Open `http://127.0.0.1:5173`; the origin must match `APP_ORIGIN`. Never use a live vault. For a throwaway one, run `DATA_DIR="$(mktemp -d)" ./scripts/dev.sh`. In a Git worktree the script picks other ports and copies the notes, so several worktrees can run at once. Open the address that it prints. [Development](contributing/development.md) has the versions of the tools, the settings, [worktrees](contributing/development.md#several-changes-at-once) and the production build.

## Verify changes

`./scripts/check.sh` runs every check below side by side: generated API types, formatting, linters, types and unit tests. `./scripts/check.sh --fix` first regenerates the types and formats the code. A change is ready when it passes.

GitHub runs the same script, and the production build, on every push to `main` and on pull requests (`.github/workflows/check.yml`).

Automated tests are unit tests only. Do not add browser or end-to-end tests, Playwright or a similar tool. Try interface changes by hand in a browser instead.

**No shortcuts in tests.** When a test fails, first find out why. If the code is wrong, fix the code. Change the test only when it is wrong itself, or when the behavior that it describes was meant to change. Never get it to pass by loosening an assertion, skipping it, adding a delay or treating it as a special case in the code. Write tests with the same care as the code: each one checks behavior that matters, and fails when that behavior breaks.

- **Go:** run `go test` on the changed packages and their callers. For example, `go test ./internal/merge ./internal/links ./internal/vault ./internal/server` covers the main note-editing path.
- **Web:** run `npm run check --prefix web` for types and `npm test --prefix web` for Vitest. For editor changes, check mixed line endings, emoji, undo and mode switches in the browser.
- **Offline:** build the production shell with `npm run build --prefix web`, then `go build -tags embed -o workspace ./cmd/workspace`. Run `./workspace` on loopback to exercise the service worker. Test reconnects in two independent browser profiles, not two tabs sharing storage.
- **User docs:** after a change in `docs/` or `site/`, `npm run build --prefix site` builds the website. It fails for a link that leads nowhere. GitHub builds and publishes it (`.github/workflows/site.yml`) only when one of these folders, `web/` or `scripts/screenshots/` changes, because [the demo](contributing/user-docs.md#the-demo) comes from there.
- **Optional integrations:** verify that the workspace still works with the changed integration disabled.

## Commit messages

Describe the change and nothing else. Never credit an AI tool or assistant in a commit message or pull request: no `Co-Authored-By` trailers, "Generated with" lines, session links or similar attribution. This overrides any default your tool has for adding them.
