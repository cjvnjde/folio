# Folio

Folio is a private, self-hosted notebook for one person across computers, phones and tablets. Write offline, link notes, comment on a passage and compare earlier drafts. Under the hood, each note is **a plain Markdown file** (`.md`) you can open in any text editor.

[Run locally](#run-locally) · [Install with Docker](docs/operations.md) · [On your phone](#on-your-phone) · [User guide](docs/guide.md) · [HTML examples](#embed-interactive-html) · [Screenshots](#screenshots)

![Demo of Folio: editing a note, drawing on a picture with AI, a picture gallery, a live chart, interactive HTML, an AI comment, page chat and version history](docs/demo/demo.webp)

[Download the demo in full quality](docs/demo/demo.mp4?raw=true) (MP4, 8 MB). Its AI replies come from a local test provider.

## What's in a note?

![Folio in dark mode with a folder tree, an illustrated alpine lake and a checklist for Saturday morning](docs/screenshots/workspace.jpg)

Folio saves the page above as `Trips/Alpine escape.md` and the illustration as `Trips/assets/lake.png`. Here's an excerpt from the note on disk.

```markdown
![Sunrise over the lake](assets/lake.png)

## Saturday on the lake

Meet at the **west shore** before sunrise. Walk up to the ridge while the valley is still in shadow, then follow the pines down to the boat house.

- [x] Reserve the lakeside cabin
- [x] Download the [trail notes](Trail%20notes.md)
- [ ] Pick up the canoe and two paddles
```

Press **Ctrl/⌘ E** to switch between Live Preview and [Source](#the-same-note-in-source-mode). Both edit the same text. Check a box and Folio changes `[ ]` to `[x]`. You can copy the folder into another editor with the relative links intact. Folio keeps comments, page chat and version history outside the Markdown file.

## On your phone

Folio works on iPhone and Android with the same notes, comments and page chat. [Install it as an app](docs/guide.md#install-it-as-an-app) to open it from your home screen without the browser's bars.

<p align="center">
  <img src="docs/screenshots/phone-note.jpg" alt="Alpine escape on a phone with the lake illustration, a checklist and the chat bar at the bottom" width="24%">
  <img src="docs/screenshots/phone-files.png" alt="The folder tree over the note, with the Trips folder open" width="24%">
  <img src="docs/screenshots/phone-comments.png" alt="The Comments panel over the lower part of Trail notes, with the birch grove highlighted in the note above it" width="24%">
  <img src="docs/screenshots/phone-chat.jpg" alt="Page chat over the lower part of the note, answering what to pack for Saturday" width="24%">
</p>

- **Swipe right** to bring in the files, and left to put them away.
- **Swipe a panel up** to fill the screen, down to make it smaller and down again to close it. Comments, page chat, contents and version history all work this way.
- **Press and hold a word** to select it. The row at the bottom then has comments, chat and text styles.
- **Swipe between pictures** after you open one from a [gallery](docs/guide.md#picture-galleries).

## Run locally

One Go process serves the React and CodeMirror app, watches the vault and coordinates writes to a single persistent volume. You can write notes without an AI provider, external database or Git remote.

Install Go 1.27.5 or later, a C compiler for SQLite, Git, Node 26 LTS and npm 12 to match the container build. Run these commands in Bash from the repository root.

```bash
npm ci --prefix web
npm run build --prefix web
go build -tags embed -o workspace ./cmd/workspace
read -rsp 'Owner passphrase (12–1024 bytes): ' pass; echo
export OWNER_PASSWORD_HASH="$(printf %s "$pass" | ./workspace hash-password)"
unset pass
./workspace
```

Open [Folio on localhost](http://127.0.0.1:8080). Data defaults to `./data`. The password hash initializes the first owner **once**. To [reset the password](docs/operations.md#reset-access) and revoke all sessions, stop the server, set the original `DATA_DIR` and pipe a new password into `./workspace reset-password`. Both password commands read from standard input so you can keep passwords out of shell history.

For development with hot reload, copy `.env.example` to `.env` (gitignored), set `APP_ORIGIN=http://127.0.0.1:5173` and run `./scripts/dev.sh`. It loads `.env`, starts the Go API and Vite together and asks for an owner password on the first start of a new `DATA_DIR`. Open `http://127.0.0.1:5173`. Values in `.env` must be valid shell syntax, so quote values containing spaces.

## Start writing

- **Create and link notes.** Choose **New note** or **+** beside a folder. Type `@` to insert a relative Markdown link or `[[` for a wiki link. Press **Ctrl/⌘ K** to search the vault.
- **Tags and templates.** Write `#trip` and click it to see every note with that [tag](docs/guide.md#tags). Start a page from a [template](docs/guide.md#templates) and fill in its blanks with Tab.
- **Edit in place.** Click a table cell to type or drag across cells to select text. Click a [flowchart](docs/guide.md#flowcharts) or a [sequence diagram](docs/guide.md#sequence-diagrams) to move and connect its parts. Select an image to resize it. Double-click a [canvas](docs/guide.md#canvases) to draw over the full page. Use **Show source** (`</>`) to edit a single block's markup.
- **Leave a comment.** Select text and choose **Comment**, or use the comment icon on an image, table or diagram. Find and resolve discussions in the **Comments** sidebar.
- **Revisit a draft.** Open **Version history** to preview or compare a saved version. Browsing leaves the note unchanged. **Apply version** starts a new branch and keeps the earlier edits available.
- **Customize the editor.** Adjust the theme, font size and page width in **Settings**.
- **Work offline.** **Keep me signed in** enables [offline work](docs/sync.md) by default. The local cache is unencrypted. On a shared device, leave that box unchecked and wait for the sidebar cloud to show **Synced** on hover before closing the tab.

## Embed interactive HTML

### Live views of a Markdown table

Hover over any ordinary Markdown table and choose **Create live chart**, or try **Insert block → Live chart**. Edit a cell and the chart updates as you type. Choose a numeric column to compare values or a text column to count categories. The table stays plain Markdown.

The column picker and chart are separate HTML blocks. They share the selected column while the note is open. [See the live chart](#a-chart-linked-to-a-markdown-table), [inspect the Markdown](web/src/editor/live-chart.md) or [build a task filter with two widgets](docs/guide.md#filter-text-from-a-table).

### A calculator inside the note

Copy this entire block, including the backticks, into a note. In Live Preview, drag the slider to estimate walking time for a six-kilometre route.

````markdown
```html-embed
<style>
  body { padding: 1rem; font: 16px system-ui }
  input { width: 100%; margin: 1rem 0 0; accent-color: #38998b }
</style>
<label for="pace">Minutes per kilometre</label>
<input id="pace" type="range" min="10" max="30" value="15">
<output id="total" for="pace"></output>
<script>
  const pace = document.querySelector('#pace')
  const total = document.querySelector('#total')
  function update() {
    total.textContent = pace.value + ' min/km × 6 km = ' + pace.value * 6 + ' min'
  }
  pace.oninput = update
  update()
</script>
```
````

### A chart in a separate file

Open [elevation.html](docs/examples/elevation.html), download the raw file and drop it into a note. Click **Birch grove** or **Ridge lookout** to move the marker and read the distance and elevation. If the file is already in the note's `assets` folder, embed it with a relative path.

```markdown
![Ridge loop](assets/elevation.html)
```

[See the elevation chart and calculator in Folio](#a-chart-and-a-calculator-in-live-preview). Each preview runs in an isolated frame. Keep scripts and styles in the file. The widget can't fetch dependencies or write changes back to the note. Its state can reset when you reopen it. Use a regular `html` code fence to [display the code](docs/guide.md#interactive-html) without running it.

## Properties and views

Use **Page actions → Properties** for YAML fields and **Insert block → Dynamic view** for live tables or lists of matching notes and tasks. Hover over a note link to preview it. [See examples](docs/guide.md#properties-and-dynamic-views).

## Reference passages and files in page chat

Folio intentionally uses one chat and one send action for questions and changes. Replies stream as they arrive. The assistant can look up other notes, open links and [search the web](docs/ai.md#web-access). Ask it to create a brief from this page, update several notes or move a folder. It organizes files on request and applies validated changes automatically. Posting a passage comment also asks the assistant when AI is enabled and available.

Mentions help locate files. With AI enabled, the provider can receive content from across the vault without a separate approval. See [what leaves the note](docs/ai.md#what-leaves-the-note).

With [AI configured](docs/ai.md), press **Ctrl/⌘ J** to open page chat. Select a passage and choose **Chat**, then repeat with a second passage. You can write “Connect @selection:1 and @selection:2 in a single sentence.” Hover over a reference to preview the text or click it to jump there. The references stay in the draft as you move around the page.

Drop a file into chat, choose **+ → From device** or type `@` to reference a file in the vault. Click its filename in the draft to see the full path. Ask Folio to insert a screenshot as an inline image or add a download link to a ZIP. The model gets file metadata and a Markdown link first. It can request [supported content](docs/ai.md#what-leaves-the-note) during that turn. Archives stay in the vault.

You can also [ask about a local PNG or JPEG](docs/ai.md#image-comments) from its comment box, have AI draw arrows, boxes and labels on it, or request an edit. Drawings and edits keep the original image. You can undo AI changes in the editor and choose models and thinking levels in **Settings → AI**.

## Connect an agent

With [MCP](docs/mcp.md), an agent can do [what the assistant in the app can](docs/tools.md): search the vault, organize folders, move files, edit notes, draw on canvases, manage comments and recover versions. To link a file already in Folio, use `lookup` and `attach_file`. Set `MCP_UPLOAD_DIR` on the local stdio client to [import a file](docs/mcp.md#import-a-local-file) without passing its contents through the model. Git sync and permanent trash deletion each require a separate grant.

## Run and maintain Folio

| Task | Reference |
| --- | --- |
| Deploy one writer, configure secrets or reset a password | [Docker and Dokploy](docs/operations.md) · [Security](docs/security.md) |
| Recover notes or back up the server | [Version history](docs/guide.md#compare-and-recover-versions) · [Git and volume backups](docs/git.md) |
| Connect an agent or build a client | [MCP](docs/mcp.md) · [HTTP API](docs/api.md) · [AI protocol](docs/ai.md#folio-http-protocol) |
| Develop the Go and React monorepo | [Architecture, development loop and checks](docs/architecture.md) |

Trash is recoverable for 30 days unless cleared sooner. Daily cleanup removes unreferenced attachments. Link files from a note to keep them. A reference in Trash still counts.

**Back up the complete stopped volume**, including `vault/`, `state/` and `recovery/`. Git pushes include passage comments but omit private page chat and intermediate revisions. A server snapshot cannot capture drafts still on a browser.

See the [documentation index](docs/README.md) and [implementation limits](docs/coverage.md) for more detail.

## Screenshots

These screenshots follow one sample trip through Folio. The chat and comment examples use a local test provider. For Folio on a phone, see [On your phone](#on-your-phone).

### The same note in Source mode

![Alpine escape in Source mode with the Markdown image path, heading, emphasis, link and task list visible](docs/screenshots/source.png)

### Selecting text to format, ask or comment

![A highlighted phrase in Morning light with formatting, Chat and Comment controls](docs/screenshots/selection.png)

### Editing a table and viewing code

![A selected aperture cell, row and column handles, and a JavaScript block in the photography shot list](docs/screenshots/block-actions.jpg)

### Browsing pictures in a gallery

![A row of illustrated postcards that runs to the edge of the page, with comment, zoom and draw buttons on the birch grove](docs/screenshots/gallery.jpg)

### A chart linked to a Markdown table

![The Saturday trails table with the 220 metre cell selected and the Ascent dropdown controlling a separate bar chart](docs/screenshots/live-chart.png)

### A chart and a calculator in Live Preview

![An interactive ridge elevation profile and a pace slider showing 96 minutes for six kilometres](docs/screenshots/html.png)

### Discussing a Mermaid diagram

![Light mode with two routes to the boat house and a conversation beside the diagram](docs/screenshots/diagram.jpg)

### Asking about an image

![A comment beside a lake illustration discussing the contrast between the canoe and the water](docs/screenshots/image-edit.jpg)

### Reviewing comments in the sidebar

![The Comments sidebar with a highlighted passage, a diagram thread and resolve controls](docs/screenshots/comments.png)

### Comparing versions across branches

![Version history showing a branch from version 3 and a comparison with version 4 before applying changes](docs/screenshots/history.png)

### Referencing two passages in one prompt

![Two numbered references in page chat with a preview of the second passage and its matching highlight](docs/screenshots/passages.png)

### Attaching a file to a draft

![The floating composer with Trail maps.zip attached and a compact filename in the prompt](docs/screenshots/link-only.jpg)

### Adding a download link from docked chat

![The new Trail maps link under Offline maps with the conversation docked on the right](docs/screenshots/file-link.jpg)

## License

[MIT](LICENSE) © 2026 Vitalij Nykyforenko
