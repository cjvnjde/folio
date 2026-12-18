# Folio

A private, single-owner Markdown workspace. The Go server embeds the React/CodeMirror application, serves the API and watches a plain directory. One process, one writer, one persistent volume. No AI provider, external database or Git remote is required to write notes.

## Run locally

Use Go 1.27.5+, a C compiler for SQLite, Git, Node 24+ and npm. Build from the repository root:

```sh
npm ci --prefix web
npm run build --prefix web
go build -tags embed -o workspace ./cmd/workspace
read -rsp 'Owner passphrase (12+ bytes): ' pass; echo
export OWNER_PASSWORD_HASH="$(printf %s "$pass" | ./workspace hash-password)"
unset pass
./workspace
```

Open `http://127.0.0.1:8080`. Data defaults to `./data`. The password hash initializes the first owner **once**. Subsequent changes to that environment variable do not reset access. To reset locally and revoke all sessions, stop the server, set the original `DATA_DIR` and pipe a new password into `./workspace reset-password`. Both password commands read stdin; avoid putting passwords into command arguments or shell history.

For development, run `APP_ORIGIN=http://127.0.0.1:5173 go run ./cmd/workspace` with the same data settings, and `npm run dev --prefix web` separately. Vite proxies `/api` to the loopback server. The Go module contains `cmd/workspace` and `internal/`; the web package and browser lockfile live in `web/`. Run `go test ./...`, `npm test --prefix web` and `npm run build --prefix web` for the server, browser tests and production type/build checks.

## Docker and Dokploy

1. `docker build -t folio .` and `cp .env.example .env`. Generate a hash with `printf %s "$pass" | docker run -i --rm folio hash-password`. Put the entire result inside **single quotes** in `.env` so Compose preserves every `$`. Do not commit `.env`. For a mounted secret, set `OWNER_PASSWORD_HASH_FILE` to the mounted file and set `OWNER_PASSWORD_HASH` to `from-file` for the Compose presence check. File settings take precedence. Mount secrets read-only and readable by UID 10001.
2. Locally: `docker compose -f compose.yaml -f compose.local.yaml up --build`. In Dokploy use `compose.yaml` alone. Set `APP_ORIGIN` to the exact external HTTPS origin without a path. Route it to `workspace:8080`, terminate TLS at the proxy, preserve the browser `Origin` header and disable buffering for SSE. Set proxy body limits at least 1 MiB above `UPLOAD_LIMIT_MIB` (default 64); allow long-lived streams. No forwarded headers are needed.
3. Keep the same `workspace_data` volume and project name on redeploy. Run **one** writer replica. `/healthz` reports readiness only. The container runs as UID 10001; give it ownership of any bind-mounted data. For a password reset with the service stopped, pipe the new password into `docker compose run --rm -T workspace reset-password`.

## Writing and syncing

- Open a folder in the tree, or use Ctrl/⌘ O to switch files and Ctrl/⌘ Shift F to search the vault. Ctrl/⌘ F finds text in the note. F2 renames a tree entry. The filename is independent of the first heading. Use **More actions** for outline, backlinks, width, history and downloads.
- Ctrl/⌘ E toggles source without converting the note. Edit a span to see its delimiters. Use `[[` for links and `#` for headings; follow with a modifier-click. Paste or drop media beside a note in `assets/` or choose a common folder under Settings. Notes must be valid UTF-8, at most 4 MiB. External `.md` files exceeding those limits stay on disk outside the editor index. Thread positions count UTF-16 code units in the exact saved string, including both characters of CRLF.
- On a **trusted browser**, choose **Settings → Make vault available offline** to download notes and comments, optionally pinning attachment folders. Visit once online and allow the service worker to install. Untrusted browsers keep edits in memory only: wait for **Synced** before closing. Ctrl/⌘ S attempts a flush. Export pending work if the device runs out of space or cannot sign in.
- This is not an encrypted offline vault. Anyone with access to a trusted profile can read its cache. Browser deletion or eviction can lose unsent work, and remote revocation cannot erase a disconnected cache. Sync and sign out to forget a device. A worker upgrade waits until previous tabs close.
- A conflicting edit does not block writing. Open **Version history** to compare, inspect merge alternatives or restore as a new edit. Concurrent timestamps are estimates corrected against the server, not guaranteed physical ordering. Direct filesystem edits are reconciled, but uncoordinated programs can still race a save. Stop the server before large external reorganizations, or use [MCP with revision checks](docs/mcp.md).

## AI

Set `AI_BASE_URL` to an OpenAI-compatible API root including `/v1`, `AI_MODEL` to the provider's exact model ID (e.g. `gpt-6-luna`), and `AI_API_KEY_FILE` to a mounted key or use the deployment secret `AI_API_KEY`. Use HTTPS outside loopback. The Go adapter posts to `/chat/completions`; keys never go to the browser. Settings shows the destination and model. `AI_MAX_CALLS` and `AI_MAX_OUTPUT_BYTES` limit a request's section count and each response. No agent runtime or shell is exposed.

Select a passage for **Comment** (private), **Ask AI** or **Edit selection**. Ctrl/⌘ Alt M comments; Ctrl/⌘ J focuses the page composer. Only an explicit send contacts the provider. Review the selection, attached context and conversation first. Ask has no write authority. Edit proposals are checked against the captured source, then applied in the editor or held for review. Enable preview before applying in Settings. AI responses are suggestions, not backups.

## Data and recovery

`DATA_DIR/vault/` contains normal Markdown, assets, `.workspace/manifest.json` and `.workspace/threads/`. To import a directory, place its contents there before startup. Do not put secrets in the vault. **Portable passage comments travel with Git pushes**; page chats stay in private SQLite state. Git is grouped history, not the sync engine. See [Git checkpoint, remote and restore instructions](docs/git.md).

For a full backup, stop the writer and copy the complete volume including `state/`, `recovery/`, hidden vault metadata and `.git`. Restore into an empty volume with the same ownership before starting. Do not copy a live SQLite file by itself. Git alone loses sessions, private chat, device receipts, intermediate revisions and recovery alternatives. Server recovery history is retained without automatic pruning; budget disk space accordingly. A volume backup cannot capture drafts still on a disconnected device.
