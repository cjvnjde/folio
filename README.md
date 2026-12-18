# Folio

A private, single-owner Markdown workspace. The Go server embeds the React/CodeMirror application, serves the API and watches a plain directory. One process, one writer, one persistent volume. No AI provider, external database or Git remote is required to write notes.

**[Documentation](docs/README.md)** · [User guide and shortcuts](docs/guide.md) · [Install with Docker](docs/operations.md) · [Original brief and current limits](docs/coverage.md)

## Run locally

Use Go 1.27.5+, a C compiler for SQLite, Git, Node 24+ and npm. From the repository root in Bash:

```bash
npm ci --prefix web
npm run build --prefix web
go build -tags embed -o workspace ./cmd/workspace
read -rsp 'Owner passphrase (12–1024 bytes): ' pass; echo
export OWNER_PASSWORD_HASH="$(printf %s "$pass" | ./workspace hash-password)"
unset pass
./workspace
```

Open `http://127.0.0.1:8080`. Data defaults to `./data`. The password hash initializes the first owner **once**. Subsequent changes to that environment variable do not reset access. To reset locally and revoke all sessions, stop the server, set the original `DATA_DIR` and pipe a new password into `./workspace reset-password`. Both password commands read stdin; avoid putting passwords into command arguments or shell history.

## Start writing

1. Create a folder and note, or [import a copy of an existing vault](docs/operations.md#import-an-existing-vault). Use Ctrl/⌘ O to open a file, Ctrl/⌘ E to switch between Live Preview and Source, and `[[` to link notes.
2. Select a passage to comment or press Ctrl/⌘ J for page chat. [AI](docs/ai.md) is optional. **Edit applies validated changes directly by default**; enable preview in Settings to approve them first.
3. Wait for **Synced** before closing an untrusted tab. For [offline work](docs/sync.md), trust only a private browser and download the vault in Settings. Its cache is not encrypted.

## Run and maintain Folio

| Task | Reference |
| --- | --- |
| Deploy one writer, configure secrets or reset a password | [Docker and Dokploy](docs/operations.md) · [Security](docs/security.md) |
| Recover notes or back up the server | [Version history](docs/guide.md#compare-and-recover-versions) · [Git and volume backups](docs/git.md) |
| Connect an agent or build a client | [MCP](docs/mcp.md) · [HTTP API](docs/api.md) · [AI protocol](docs/ai.md#folio-http-protocol) |
| Develop the Go and React monorepo | [Architecture, development loop and checks](docs/architecture.md) |

**Git is not a full backup.** Passage comments travel with Git pushes, while page chat and intermediate revisions do not. Back up the complete stopped volume, including `vault/`, `state/` and `recovery/`. A server snapshot cannot capture drafts still on a browser.
