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
2. Click an image or diagram to select it, or click a table cell to edit it. Drag across cells to select a passage. Right-click and choose **Comment** to start a discussion, or use the comment icon in the top-right controls. **Show source** (`</>`) opens the underlying Markdown.
3. Press Ctrl/⌘ J for page chat. With [AI](docs/ai.md) enabled, you can ask for changes and undo them in the editor. Ask about a local PNG or JPEG or request a change in the same [image comment](docs/ai.md#image-comments). AI sees the picture, and edits keep the original.
4. Open **Settings** to adjust the theme, editor font size and page width. Under **AI**, review enabled models and thinking levels, change defaults or refresh the provider catalog.
5. **Keep me signed in** enables [offline work](docs/sync.md) by default. The cache is unencrypted. On a shared device, uncheck it and wait for the sidebar cloud to show **Synced** on hover before closing the tab.
6. Open **Version history** to preview or compare a saved version. **Apply version** starts a branch and keeps the earlier edits available.

| Work with blocks | Discuss a diagram | Edit an image |
| --- | --- | --- |
| [![Image, table and code controls in the Markdown editor](docs/screenshots/block-actions.jpg)](docs/screenshots/block-actions.jpg) | [![A Mermaid route map with a comment beside it and an editable itinerary table below](docs/screenshots/diagram.jpg)](docs/screenshots/diagram.jpg) | [![A trail badge after a color change, with links to the original and edited copy in the comment bubble](docs/screenshots/image-edit.jpg)](docs/screenshots/image-edit.jpg) |

The screenshots use sample notes. The image edit ran through a connected image model.

**Retention:** Trash is recoverable for 30 days unless cleared sooner. Daily cleanup removes unreferenced attachments. Link files from a note to keep them; a reference in Trash still counts.

## Reference passages and files in page chat

Select text and choose **Ask** to add a reference to your prompt. Repeat to compare different parts of the page, then hover over a reference to preview it. For example, “Rewrite @selection:1 in the style of @selection:2.”

Drop a ZIP into chat or choose **+ → From device**. Ask “Add a download link under Reference files.” Folio stores the archive in the vault and gives the model its path, size and a relative Markdown link. The model can request supported files during that turn, including previews of larger images. Attach a screenshot to see its preview and ask Folio to insert it as an inline image.

| Reference passages | Attach a file | Open the link in the note |
| --- | --- | --- |
| [![Two passage references with the current selection highlighted](docs/screenshots/passages.png)](docs/screenshots/passages.png) | [![Page chat with Backend handbook.zip attached](docs/screenshots/link-only.jpg)](docs/screenshots/link-only.jpg) | [![The new Markdown download link under Reference files with the chat docked on the right](docs/screenshots/file-link.jpg)](docs/screenshots/file-link.jpg) |

These examples use a sample workspace and a local test provider. The link is an ordinary, undoable Markdown edit.

## Connect an agent

With [MCP](docs/mcp.md), an agent can search the vault, organize folders, move files, edit notes, manage comments and recover versions. To link a file already in Folio, use `lookup` and `attach_file`. Set `MCP_UPLOAD_DIR` on the local stdio client to [import a file](docs/mcp.md#import-a-local-file) without passing its contents through the model. Git sync and permanent trash deletion each require a separate grant.

## Run and maintain Folio

| Task | Reference |
| --- | --- |
| Deploy one writer, configure secrets or reset a password | [Docker and Dokploy](docs/operations.md) · [Security](docs/security.md) |
| Recover notes or back up the server | [Version history](docs/guide.md#compare-and-recover-versions) · [Git and volume backups](docs/git.md) |
| Connect an agent or build a client | [MCP](docs/mcp.md) · [HTTP API](docs/api.md) · [AI protocol](docs/ai.md#folio-http-protocol) |
| Develop the Go and React monorepo | [Architecture, development loop and checks](docs/architecture.md) |

**Git is not a full backup.** Passage comments travel with Git pushes, while page chat and intermediate revisions do not. Back up the complete stopped volume, including `vault/`, `state/` and `recovery/`. A server snapshot cannot capture drafts still on a browser.

## License

[MIT](LICENSE) © 2026 Vitalij Nykyforenko
