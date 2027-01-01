# Development

## What you need

Go 1.27.5 or later, a C compiler for SQLite, Git, Node 26 LTS and npm 12. The tests of the [Python sandbox](ai-protocol.md#python-sandbox) need Python 3.9 or later, without packages.

```bash
npm ci --prefix web
```

## Run Folio

1. Copy `.env.example` to `.env`, which Git ignores. Set `APP_ORIGIN=http://127.0.0.1:5173` and, if you like, `DEV_OWNER_PASSWORD`. Values must be valid shell syntax: quote those with spaces.
2. Start the API and the web app, both with reload:

```bash
./scripts/dev.sh
```

3. Open `http://127.0.0.1:5173`, not `localhost`. The address must match `APP_ORIGIN`.

The script loads `.env` (variables that are already set win), builds the Go API for port 8080 and starts Vite on port 5173. On the first start of a new data folder, it takes the password from `DEV_OWNER_PASSWORD` or asks for one. Later changes of that variable do nothing: stop the server and [reset the password](../docs/maintain/security.md#change-the-password).

Notes go to `./data`. Never use a real vault. For one that you throw away:

```bash
DATA_DIR="$(mktemp -d)" ./scripts/dev.sh
```

After a change in Go, start the script again. All settings are in the [user docs](../docs/reference/settings.md).

### Several changes at once

Each Git worktree can run its own Folio beside the main checkout:

```bash
git worktree add ../folio-feature -b feature
```

Start `./scripts/dev.sh` there as usual and open the address that it prints, such as `http://folio-feature.localhost:5183`. On the first start, [worktree.sh](../scripts/worktree.sh) prepares the worktree:

| What | How |
| --- | --- |
| Ports | Free ones, written to `.env.worktree`. They win over `.env` and the environment |
| Address | A name of its own. Browsers share cookies between ports but not between names, so signing in to one copy doesn't sign you out of another |
| Notes | A copy of `./data` in the main checkout, with the same password. Changes in one don't reach the other. Scheduled tasks are off in the copy, unfinished answers don't go on there, and the search by meaning sends nothing until you let it go on in the settings |
| Settings | From the `.env` of the main checkout, unless the worktree has one. AI providers and MCP servers that were added in the app don't work in the copy, because `state/secrets.key` stays behind: save their keys again there, or use `.env` |
| Git | `GIT_MODE=local` in `.env.worktree`, so that test notes never get into your repository |
| `.claude/launch.json` | If the main checkout has one: the same servers on the ports of the worktree. It is written again each time |

Delete `data/` in the worktree for a fresh copy, or `.env.worktree` for other ports. Removing the worktree removes both.

### The Python sandbox

Only Docker isolates the scripts. To try the feature without it, start `SANDBOX_SOCKET=/tmp/folio-sandbox.sock python3 sandbox/server.py` with the packages of its [requirements.txt](../sandbox/requirements.txt), and Folio with `AI_SANDBOX_URL=unix:///tmp/folio-sandbox.sock`. What the assistant writes then runs on your computer with your rights.

The versions of the packages are fixed. To raise them, install the seven at the top of `requirements.txt` without versions in a clean Python of the version in its `Dockerfile`, write what `pip freeze` says into the file, build the image and let the assistant draw a plot.

Only Linux tells the server which processes a script left behind, so on a Mac they live on, and the test for it is skipped.

### The engine of sheets

The browser takes it from the package `@ironcalc/wasm`, and the server has a copy in `internal/sheet/engine.wasm.gz`. After an update of the package, run `./scripts/sheet-engine.sh`, or a test fails. Both must be the same, because both calculate the same files.

### The production build

The service worker, and so everything offline, exists only in this build:

```bash
npm run build --prefix web && go build -tags embed -o workspace ./cmd/workspace
```

Run `./workspace` with the same variables and a password hash, as in [Without Docker](../docs/install/without-docker.md). Build it again after each change of the web app.

## Check a change

```bash
./scripts/check.sh --fix
```

This generates the API types, formats the code and runs all checks side by side: formatting (gofmt, Prettier), linters (go vet, staticcheck, oxlint), types and unit tests. It prints one line for each check, and the output of those that fail. Without `--fix` it changes nothing but the generated types. GitHub runs the same script for each push to `main` and each pull request.

The website is separate, so that it is built only when it changes. After a change in `docs/` or `site/`, run `npm ci --prefix site` once, and then `npm run build --prefix site`. It fails for a link that leads nowhere. The website also has [a demo of the app](user-docs.md#the-demo), which is built from `web/`.

These are quicker while you work:

| Change | Command |
| --- | --- |
| Storage or merge | `go test ./internal/merge ./internal/links ./internal/sheet ./internal/vault` |
| API or integrations | `go test ./internal/server ./internal/tools ./internal/document ./internal/ai ./internal/bridge ./internal/mcpclient ./internal/backup ./cmd/workspace` |
| Python sandbox | `go test ./internal/sandbox`, and `python3 -m unittest` in `sandbox/` |
| Web app | `npm run check --prefix web` for types, `npm test --prefix web` for the tests |

There are only unit tests, no browser tests. Try changes of the interface by hand:

- **Editor:** mixed line endings, emoji, undo, and switching between Live Preview and Source.
- **Offline:** two separate browser profiles, not two tabs, which share their storage.
- **Integrations:** also with the integration turned off.
- **Looks:** light and dark, and a phone.

## Check a deployment

Do this with a workspace that has no real notes:

- **Process:** `docker compose exec -T workspace /app/workspace healthcheck` ends with 0. This says nothing about Git, the AI provider or OAuth.
- **Privacy:** a private window shows the sign-in page, and `GET /api/tree` without a session returns 401.
- **Save:** write a note, wait for **Synced**, and open it in a second profile. Rename it and open the old address. The version history has both edits.
- **Offline:** wait for the service worker, disconnect, edit and reload. Connect again, and look at the second profile.
- **Agents:** one call that the grant allows, and one that it doesn't.
