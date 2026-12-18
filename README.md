# Folio

A private, single-owner Markdown workspace. The Go server embeds the React/CodeMirror application, serves the API and watches a plain directory. One process, one writer, one persistent volume. No AI provider, external database or Git remote is required to write notes.

**[Documentation](docs/README.md)** · [User guide and shortcuts](docs/guide.md) · [Install with Docker](docs/operations.md) · [Original brief and current limits](docs/coverage.md)

![Folio in dark mode showing a trip plan with a lake illustration, checklist, file tree and collapsed page chat](docs/screenshots/workspace.jpg)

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

1. Choose **New note** or the **+** beside a folder. Enter a title, then press Enter to write. Use Ctrl/⌘ K to search and Ctrl/⌘ E to switch between Live Preview and Source. Type `@` to insert a relative Markdown link or `[[` for a wiki link.
2. Select text and choose **Comment**, or right-click an image or Mermaid diagram to start a discussion beside it. A left-click selects the preview. The comment icon opens an existing discussion or starts one.
3. Press Ctrl/⌘ J for page chat. With [AI](docs/ai.md) enabled, you can ask for changes and undo them in the editor. For a local PNG or JPEG, **Edit image** sends the picture to the selected image model and keeps the original. Choose **Comment** to leave a note without sending the picture.
4. Open **Settings** to adjust the theme, editor font size and page width. Under **AI**, review enabled models and thinking levels, change defaults or refresh the provider catalog.
5. **Keep me signed in** enables [offline work](docs/sync.md) by default. The cache is unencrypted. On a shared device, uncheck it and wait for the sidebar cloud to show **Synced** on hover before closing the tab.

| Discuss a diagram | Edit an image |
| --- | --- |
| [![A Mermaid route map with a comment beside it and an editable itinerary table below](docs/screenshots/diagram.jpg)](docs/screenshots/diagram.jpg) | [![A lake illustration after a color change, with links to the original and edited copy in the comment bubble](docs/screenshots/image-edit.jpg)](docs/screenshots/image-edit.jpg) |

The screenshots use sample notes and a local test provider for the example responses.

**Retention:** Trash is recoverable for 30 days unless cleared sooner. Daily cleanup removes unreferenced attachments. Link files from a note to keep them; a reference in Trash still counts.

## Run and maintain Folio

| Task | Reference |
| --- | --- |
| Deploy one writer, configure secrets or reset a password | [Docker and Dokploy](docs/operations.md) · [Security](docs/security.md) |
| Recover notes or back up the server | [Version history](docs/guide.md#compare-and-recover-versions) · [Git and volume backups](docs/git.md) |
| Connect an agent or build a client | [MCP](docs/mcp.md) · [HTTP API](docs/api.md) · [AI protocol](docs/ai.md#folio-http-protocol) |
| Develop the Go and React monorepo | [Architecture, development loop and checks](docs/architecture.md) |

**Git is not a full backup.** Passage comments travel with Git pushes, while page chat and intermediate revisions do not. Back up the complete stopped volume, including `vault/`, `state/` and `recovery/`. A server snapshot cannot capture drafts still on a browser.
