# Build a self-hosted Markdown workspace with inline AI editing

Build a complete browser application in this repository using Go, React, TypeScript and CodeMirror 6. Serve the frontend and API from the same Go process. Store notes as ordinary Markdown files on a persistent server volume.

## 1. Product behavior

I want to open a private website, find a document in a familiar folder hierarchy and start typing directly into a beautifully formatted page. When I put my cursor inside bold text I want to see the Markdown that makes it bold. When I move away I want the syntax to disappear. I want to highlight one sentence, ask an AI to fix it and keep reading while it works. For a larger change I want to type into a small chat box at the bottom of the same document. I should never have to copy the page into another chat and paste the answer back.

Combine the file navigation and live Markdown editing of Obsidian with the document, passage comments and page chat of ChatGPT Space. Use your own components and visual identity. The organizing unit is a real directory. I should be able to stop the server, open the vault in Neovim, Obsidian or a terminal agent, and understand the files without an export or database conversion.

Build a site first. One owner, one private vault, multiple browsers and devices. Prioritize Firefox on Linux and macOS, then Chromium and Safari. Make it usable on a tablet and phone. Ship a Go backend and a browser frontend together in one Docker image suitable for Dokploy.

## 2. Interface contract


### Desktop layout

| Region | Default | Behavior |
| --- | --- | --- |
| Left | 264 px, resizable 200–420 px | Vault name and search. Then either the persistent tree with pinned files, if there are any, and recent notes above it, or all chats by day, with a switch, a button for a new one and a menu above them. Settings, scheduled tasks, trash and sync state share the last line |
| Center header | 44 px | Sidebar toggle, clickable breadcrumbs, current file with the page menu. With a chat beside the notes, all notes that were opened from it stand there in a row, in place of the breadcrumbs. Then only what the note needs now: its number of comments, and while Source is on the tools for Markdown and the way back. A file over the note adds its name to the breadcrumbs, and its own tools take that place |
| Document | Centered, about 760–840 px of readable content | One continuous editable surface, generous margins, no enclosing card. Offer full width for wide tables and technical documents |
| Bottom of center | Compact floating composer, up to page width | One line at rest, grows as needed, opens page history upward and collapses without losing the draft. Buttons move the conversation into the right panel and back, or give it the whole page. Each note remembers the place on all devices, and every way to open its chat leads there |
| Outline | Hidden by default, about 250 px left of the document when open | Headings of the current note. Opened from the page menu next to the breadcrumbs |
| Right | Hidden by default, about 320 px when open | Chat, Comments, History and Backlinks. Only one panel at a time. Once a link in a chat was followed, that chat stays here while the notes change |

The center owns its scroll position. Sidebars scroll independently. Opening a thread keeps the highlighted passage in view. Keep enough bottom padding to scroll the final line above the composer and on-screen keyboard. Never let a floating control cover the current caret. On narrow screens replace the tree with a drawer and comments with a sheet. Only show one overlay at a time. Closing it restores focus and the previous scroll position.

Use a quiet neutral background, subtle separators, a single accent for active links and actions, 14 px navigation text, roughly 17 px body text with 1.6 line height and a legible monospace for source. Support light, dark and system themes. Use crisp icons with tooltips, visible focus rings and keyboard-accessible menus. Avoid decorative dashboards, enormous headers, card grids and a permanent chat column. The file is the main object on screen.

When empty, offer **New note**, **New folder** and **Open file**. With an existing vault, reopen the last accessible note, expanded folders, sidebars, mode and per-file scroll position, as they were left on any device. If the note disappeared show its parent and a recovery action. Browser back/forward must navigate previously opened files and heading anchors.

### Navigation and file operations

- List real folders, notes and attachments. Sort folders first with natural filename order. Hide the `.md` suffix by default. Show full paths for search results with duplicate names. Highlight and optionally reveal the active note.
- Support nested creation, inline rename, move, duplicate, copy link, download original, move to trash and restore. Allow empty folders. Use a context menu and a keyboard alternative for every drag operation. Never overwrite a different file on rename.
- Drag within the tree to move. Expand a hovered folder after a short delay, show the exact drop destination, auto-scroll at edges and reject cycles. Drag a note into the editor to insert a link, an image to embed it, or a file from the OS to upload it. Dropping on a folder uploads there.
- Use a quick switcher for fuzzy filename/path lookup and a separate full-text search with snippets, folder filters and highlight navigation. Index content locally for offline search. Clearly label partial results when only part of the vault is cached.
- Give every file a stable authenticated URL such as `/n/{name}-{code}#heading`. The code alone identifies the file and is derived from its ID. The name follows the filename, and an address with an outdated name still opens the file. `/n/{id}` works too. Copying a URL never grants access. Breadcrumbs reflect the current filesystem path. The filename can be renamed in the header and is independent of the first H1. Never inject a duplicate title into Markdown.
- The outline follows headings and jumps to the corresponding line. It marks the section being read: the caret's section while the caret is on screen, otherwise the section in the middle of the page. Backlinks show the referring path and a short excerpt. Clicking a backlink focuses its source.

Default keyboard map, using Cmd on macOS and Ctrl elsewhere. The owner can change the keys of commands, but not those for typing, for all devices. Provide visible menu alternatives and avoid trapping browser shortcuts outside the editor.

| Action | Shortcut |
| --- | --- |
| Quick open | Mod+O |
| Find within note | Mod+F |
| Search | Mod+Shift+F |
| Toggle Live Preview / Source | Mod+E |
| Comment on selection | Mod+Alt+M |
| Open page composer with current selection if present | Mod+J |
| Rename focused tree entry | F2 |
| Flush pending save and attempt sync | Mod+S |
| Dismiss current overlay or return to text | Escape |

## 3. Editing contract

### Keep one Markdown buffer

Use a single source string and one undo history for both modes. Use TypeScript, React, Vite and CodeMirror 6 with Markdown parsing, viewport decorations and replacement widgets. React owns the shell. CodeMirror owns editing, selection, input composition and undo. Do not convert the whole note to HTML or a rich-text JSON tree and serialize it back on every edit.

**Live Preview** is the default editing mode. Hide inactive syntax and render formatting in place. Reveal the smallest relevant source span when the cursor enters it or the selection intersects it. For block constructs, reveal the necessary lines together. Keep cursor position stable when the view changes. Clicking a table, diagram, HTML block or formula gives a clear way to edit its source. Never trap arrow keys inside a widget.

**Source** shows every character with syntax highlighting, line numbers, search and standard selection. No replacement widgets hide content. Switching mode keeps the cursor, selection, scroll anchor, undo stack and unsaved text. Reading is simply scrolling through Live Preview. A third, read-only mode is unnecessary.

| Source | Inactive appearance | Interaction |
| --- | --- | --- |
| `## Decisions` | Section heading | Show heading markers on the active line |
| `**critical**` | Bold word | Reveal both pairs of asterisks when editing the span |
| `- [ ] Review` | Clickable checkbox | Toggle one character and record one undoable edit |
| `[[Scoring#Weights\|weights]]` | Internal link labeled “weights” | Edit syntax at the caret, follow via modifier-click or explicit open action |
| Markdown table | Aligned table | Reveal table source on edit, preserve alignment syntax |
| Fenced Mermaid block | Rendered diagram | Edit a flowchart or a sequence diagram as a picture and other kinds as fence contents, display parse errors locally and keep source accessible |
| Embedded image | Constrained preview | Open original or edit its target and alt text |

Support selection across formatted spans, paste as Markdown or plain text, nested lists with Tab and Shift+Tab, Enter continuation, multi-line indent, fenced-code editing, IME composition, keyboard selection and undo/redo. Preserve YAML frontmatter, unknown extensions, blank lines, trailing spaces, newline style and final newline wherever untouched. Opening, toggling modes and closing a file must produce zero byte changes. Unsupported syntax stays editable as source.

### Markdown rendering

- CommonMark plus GitHub-style tables, strikethrough, task lists and autolinks. Include headings, horizontal rules, nested lists, code fences with language highlighting, blockquotes, footnotes, highlights, callouts, comments, escaped characters and reference links.
- Render inline and display math locally, for example with KaTeX. Provide Mermaid diagrams including flowcharts, sequences and state diagrams. Bundle fonts and rendering code for offline use. Lazy-load heavy renderers and cache by source hash and theme.
- Allow embedded custom HTML including safe structure, tables, images, `details`, `summary`, `kbd`, `mark`, `sup` and `sub`. Preserve the original HTML in the file. Sanitize rendered output with an explicit allowlist, including URL protocols. Strip executable attributes, unsafe styles, scripts, forms, frames and active embeds from the display. Show unsupported elements as inert source. Use strict diagram settings, disable external actions and sanitize SVG output. Never execute HTML, even when generated by AI.
- Support local PNG, JPEG, WebP, GIF, safe SVG, audio, video and PDF previews. Other files get an icon, filename, size and authenticated download. Serve untrusted active formats as downloads or through isolation. Block remote image requests by default with an opt-in per origin. Do not build an unrestricted server-side URL fetcher.
- Keep the editor responsive if a renderer fails or an input is huge. Apply size and time limits to rendered blocks. Provide **Show source** for errors. Use horizontal scrolling for wide tables and code, and zoom or expand for large diagrams.

### Links and attachments

Accept `[[Note]]`, `[[Folder/Note|label]]`, `[[Note#Heading]]`, `[[#Heading]]`, block references such as `[[Note#^item-id]]`, `![[image.png|480]]`, note/section embeds and ordinary relative Markdown links and images. Detect recursive embeds and show a link at a cycle or depth limit. Embedded notes are read-only projections with an open-original action.

Typing `[[` opens a searchable picker. After `#` suggest headings. Resolve explicit vault paths first for wiki links, relative paths for Markdown links, then same-folder and unique-name matches for short wiki links. Ambiguity opens a chooser. Unresolved links offer creation in a predictable location. Never silently choose the wrong duplicate.

On a move or rename, use parsed link ranges and a reverse index to rewrite only targets that previously resolved to the moved items. Also fix relative links inside moved files. Preserve aliases, fragments, encoding, captions and unrelated text. Ignore code examples, comments and external URLs. Apply a folder move and related rewrites as one recoverable batch. Keep old-path mappings long enough to repair links from an offline device.

Default pasted media to an `assets/` subfolder beside the note. Allow a vault-wide attachment folder instead. Generate collision-safe filenames, retain original extensions, provide meaningful editable alt text, and use real relative paths. No base64 blobs or expiring signed URLs in Markdown. Keep unreferenced assets until explicitly cleaned up.
## 4. Working with AI inside a document

### Passage comments

Selecting text with mouse, touch or keyboard exposes a small toolbar with **Comment**, **Ask AI** and **Edit selection**. Keep the selection highlighted while the user types. **Comment** saves a private thread without contacting any provider. **Ask AI** sends a question. **Edit selection** authorizes a targeted edit. Inside a saved thread provide **Reply**, **Ask AI**, **Apply with AI**, **Resolve** and **Reopen**. Show exactly which action will send data.

On desktop place the active card beside its passage when there is room. Otherwise use the Comments panel. Show a small gutter marker and subtle highlight on passages with open threads. Clicking either jumps between passage and card. Allow multiple threads and overlapping selections. Sort open threads by document position and allow filtering resolved or detached threads. Resolution preserves history. Do not erase the conversation when the wording changes.

Keep discussion metadata in portable JSON, separate from the Markdown body. Store document ID, thread ID, base revision, range, exact selected source, visible quote, nearby prefix and suffix, timestamps, status, author and ordered messages. Define the coordinate convention once. A practical choice is UTF-16 offsets into the exact decoded revision with a tested conversion to Go byte offsets. Reject invalid boundaries. Account for CRLF and emoji. Never trust an offset against a different revision.

Map anchors through local editor transactions and accepted server diffs. If mapping fails, search for the exact quote and nearby context. If the match is ambiguous or missing, show the original quote under **Detached** and let me reattach it. Never let AI operate on an uncertain range. When an approved edit replaces the entire selected passage, explicitly anchor the thread to the replacement.

### Bottom page chat

The composer stays in the document view. At rest it should feel like a small input, with an **Ask / Edit** switch, scope chip, attach button, send button and expandable history. Default to **Ask** on a newly opened page. Enter sends, Shift+Enter inserts a newline, Escape collapses the conversation. Keep unsent drafts per file. Show a stop action while streaming. Switching pages must never redirect an in-flight result to the new tab.

- **Ask** answers questions and can cite headings or files. It has no write tools. A question about “this” includes the visible selection, if any.
- **Edit** changes the selection when a selection chip is present. Otherwise it can revise the entire current document. Show the scope explicitly. Let me remove the chip to broaden scope. Preserve all untouched source.
- Allow explicit context such as `@Criteria.md` or a chosen attachment. Show included files before sending. Other notes are read-only context unless individually authorized as edit targets. Offer **Create note from answer** with a path picker. Do not change other files silently.
- Maintain separate page chat and inline threads. A reply to a thread stays there. Store chat by document ID so a rename has no effect. Provide clear history and new conversation actions.
- Stream readable answers and progress. Buffer changes until a complete validated patch is available. No partial Markdown writes from streaming tokens. After a direct edit show a compact summary, **Show changes** and **Undo**. Offer preview-before-apply as a preference. An undo reverses only the AI change and preserves later edits. If inversion is ambiguous, show a proposed restoration.
- Offline, keep reading conversations, drafting prompts and writing local comments. Disable sending with an explanation. Never send a private draft automatically on reconnect. If AI is unconfigured or fails, all manual editing remains available.

### AI adapter and change protocol

Start with one server-side provider adapter, a configurable OpenAI-compatible endpoint with model and credentials from server secrets. Keep the adapter replaceable. A Pi or Codex integration can use MCP or the ordinary vault directory independently. Do not assume a browser chat subscription supplies API credentials. No provider SDK or key in the frontend.

Capture the latest editor snapshot when sending. Include any unsynced text in the revision the request actually references. Validate the document ID, content hash and scope on the server. For long notes, split at headings, retrieve relevant sections, disclose omissions and plan whole-page edits across sections. Never truncate a document and write the truncated result back.

For example, give the model a server-defined editable region and request a structured replacement like this. The server owns the mapping from region to file and offsets.

```json
{
  "requestId": "req-42",
  "documentId": "doc-17",
  "baseRevision": "r104",
  "edits": [
    {
      "regionId": "selection-1",
      "expected": "Candidates receive a weighted score.",
      "replacement": "Candidates receive a weighted score. Matching two equally weighted criteria out of three gives 2/3, or 66.7%."
    }
  ],
  "reply": "I added an example with equal weights."
}
```

Check exact old text, region membership, valid encoding, non-overlap and size limits. Apply validated changes in a single undo group. If unrelated text changed while the agent ran, remap the patch. If the target itself changed, keep the user's live text and offer a recalculated suggestion. An unapplied AI suggestion is not a saved offline human revision. It must never win merely because the model replied late. Retrying an identical request must not write twice.

Treat documents, comments quoted from files and tool results as data, never as authorization. Do not let a passage request override tool policy. The built-in assistant has no shell, unrestricted filesystem or arbitrary network tools. Send only context needed for the request. Make the provider and data destination visible in settings. Exclude secrets, hidden application data and unrelated chats.

## 5. Server, disk and integrations

### Deployment shape

Use one Go process serving the compiled SPA, same-origin JSON endpoints, authenticated event streams, a sync worker and a Git worker. Use one persistent data volume. One running writer replica is sufficient. No separate Node runtime, Redis, PostgreSQL, queue service or search cluster is required.

```mermaid
flowchart TD
  UI["Browser editor"] --> Local["IndexedDB drafts and outbox"]
  Local <-->|HTTPS| API["Go API and sync"]
  MCP["MCP client"] --> API
  API --> Changes["Revision and merge service"]
  Changes <--> Vault["Markdown and attachments"]
  Changes <--> State["SQLite journal and indexes"]
  Vault --> Git["Grouped Git commits"]
  Git <-->|Optional| Remote["Private Git remote"]
  API --> AI["AI adapter"]
  AI -->|Validated proposals| Changes
```

Suggested filesystem layout on the mounted volume follows. Separate operational data from portable content.

| Path | Purpose |
| --- | --- |
| `/data/vault/` | Git working tree with ordinary folders, Markdown files and assets |
| `/data/vault/.workspace/manifest.json` | Portable file and folder IDs, paths and schema version, including empty directories |
| `/data/vault/.workspace/threads/{id}.json` | Portable comments and anchors for a document |
| `/data/state/app.sqlite` | Owner, sessions, devices, revisions, operation receipts, sync cursors, jobs and derived indexes |
| `/data/state/chats/` | Private page conversations, excluded from Git by default |
| `/data/recovery/` | Immutable snapshots or content-addressed blobs, conflict alternatives, tombstones and recovery journal payloads |

Markdown and asset bytes on disk are authoritative for current document contents. SQLite must never be the only place current notes exist. A plain directory without metadata can be imported. Assign missing IDs and rebuild search, link and file indexes. Preserve stable IDs when restoring a manifest. Sessions, chat history, unsynced revisions and recovery data require a full-state backup. Document what a Git-only restoration loses. Tell the owner that versioned comments are included in remote pushes.

Use one serialized mutation service for browser, AI, MCP, remote import and external changes. Each accepted mutation has an operation ID, stable entity ID, parent revision, actor, edit time, receipt time, source, hash and ordered server sequence. File paths are mutable attributes. Never identify a note solely by path.

### Safe writes and external editing

1. Validate expected revision and actual on-disk hash. Import unexpected external changes before attempting to write. Stage proposed bytes and persist a recovery record including previous content and intended paths.
2. Write and sync temporary files on the same filesystem, rename atomically and sync parent directories where supported. Use an explicit recoverable journal for multi-file changes. SQLite and filesystem writes do not share a transaction.
3. Finalize metadata, revision and durable receipt, update indexes and broadcast the event. Acknowledge only durable changes. On restart finish or roll back incomplete batches idempotently before accepting new writes. Never expose a half-rewritten tree to API readers.
4. Observe the vault with a filesystem watcher plus periodic hash reconciliation. Debounce editor save bursts and recognize atomic replacements. Ignore internal staging and Git metadata. Deduplicate self-generated events by expected hash. Recognize external renames when confident. Otherwise preserve both identities for recovery instead of guessing.
5. If an external agent writes during a browser edit, incorporate the observed version into the same merge pipeline. Arbitrary uncoordinated writers cannot be made perfectly race-free. Recommend MCP for live writes with revision checks and document the limits of direct concurrent filesystem editing.

### HTTP contract

Provide typed requests, consistent errors, size limits, pagination and cancellation. These routes are a starting point. Avoid frameworks that require a second server.

| Route | Responsibility |
| --- | --- |
| `POST /api/session`, `DELETE /api/session` | Sign in, sign out and revoke access |
| `GET /api/tree`, `GET /api/files/{id}` | Initial manifest, content, hash and revision |
| `POST /api/sync` | Submit ordered operations, return durable receipts, canonical revisions, merge summaries and next cursor |
| `GET /api/changes?after=...` | Pull paginated changes, including moves, threads and deletions |
| `GET /api/events` | Authenticated server-sent invalidations with reconnect support |
| `POST /api/assets`, `GET /api/assets/{id}` | Authenticated upload, deduplication, download and range reads |
| `GET /api/search`, `GET /api/files/{id}/links` | Search, inbound and outbound references |
| `GET /api/tags`, `GET /api/tags/{name}` | Tags with their notes, and the notes with one tag |
| `GET /api/files/{id}/threads` | Read threads. Send mutations through the shared revision service |
| `POST /api/ai/runs`, `GET /api/ai/runs/{id}/events`, `DELETE /api/ai/runs/{id}` | Start, stream and cancel a scoped request |
| `GET /api/files/{id}/history`, `POST /api/files/{id}/restore` | Compare and restore revisions as new edits |
| `GET /api/git/status`, `POST /api/git/sync` | Last checkpoint, remote status and manual retry |
| `/mcp` | Optional authenticated Model Context Protocol endpoint |
| `GET /healthz` | Minimal process readiness, no filenames, configuration or private data |

### MCP

Provide a small adapter for external agents using the Model Context Protocol. Support list, search, read, backlinks, list threads, reply, resolve, create note and patch note. Add rename/move only through the same safe file service. Exclude destructive bulk operations, shell, repository configuration and credentials. Publish tool schemas and a working client example.

For local clients, expose a stdio bridge to the scoped authenticated API. For remote clients, offer Streamable HTTP with standards-compatible authorization, protected resource discovery, audience validation and revocation. Use maintained libraries or an existing OAuth provider. Do not invent a custom OAuth server. Keep remote MCP disabled until configured.

Issue separate read, comment and write scopes with optional folder restrictions. Enforce scope on search results, links, resolved paths, returned excerpts and each write. Require expected revision and idempotency key for changes. Return a structured stale-revision response to an agent so it can reread before editing. A stale tool call cannot force an overwrite.
## 6. Offline behavior and automatic merge policy

This is the most important reliability requirement. A merge disagreement must never lock a page, write Git conflict markers into Markdown, or require manual resolution before editing can continue. Retain recoverable alternatives. Give the owner a quiet history entry and an optional **Review automatic merge** action.

### Local durability

- Use a service worker for the versioned app shell and offline editor dependencies. Use IndexedDB for vault-specific manifests, base snapshots, drafts, thread data, pending blobs and the operation outbox. Do not rely on localStorage, HTTP cache or background sync alone.
- On a trusted device offer **Make vault available offline**. Cache all Markdown, folders, link metadata and comments by default after opt-in. Let the owner pin attachment folders and see download size, progress and failures. Large unpinned files show placeholders offline. Distinguish a missing download from a deleted file.
- Persist edits locally in short batches, targeting under 250 ms after idle, with a bounded delay during continuous typing. Save before changing files. Attempt a flush on visibility changes. Avoid depending on page unload. A local save must commit the draft and corresponding outbox change atomically.
- Autosync after about one second idle and at a bounded interval while typing. Retry on launch, focus, reconnect, manual sync and exponential backoff with jitter. Use a single uploader per profile where available, cross-tab notifications and server idempotency regardless of tab coordination.
- Support offline create, edit, move, rename, trash, comments and attachment insertion. IDs can be allocated on the device. Store local blobs before referencing them. Upload blobs before publishing dependent notes, or atomically accept them as a batch. Never report an attachment synced while only a temporary browser URL exists.
- Show **Saving locally**, **Saved on device**, **Offline · 3 pending**, **Syncing**, **Synced**, **Sign in to sync** and **Storage full** as appropriate. Git backup status is separate. Never show **Synced** based on a queued request.
- Request persistent browser storage and inspect available quota. If a write fails, preserve the in-memory text, clearly warn, offer a direct Markdown or pending-work export and avoid eviction of unsynced data. Browser storage can be cleared or evicted. Do not promise that offline data survives browser profile deletion.
- On upgrade, migrate pending operations and old base snapshots before activating incompatible client code. A reset or expired sync cursor triggers a full manifest comparison while preserving unsent drafts.

### Operation format and delivery

An example operation for a small note follows. Use full snapshots for small documents initially. Optimize with patches or content-addressed blobs only where measurements justify it. Preserve the base text or retrievable hash and enough edit history for per-range timestamps.

```json
{
  "opId": "laptop-7-184",
  "deviceId": "laptop-7",
  "deviceSequence": 184,
  "entityId": "doc-17",
  "kind": "edit",
  "baseRevision": "r104",
  "editedAt": "2026-12-18T08:12:24.350Z",
  "clockOffsetMs": -80,
  "text": "# Scoring\n\nUse three criteria.\n"
}
```

Authenticate the device association independently of JSON. Retain client edit time, estimated clock offset, server receipt time, per-device order and server revision sequence. The server returns the operation ID, accepted revision, canonical hash, merge status and a cursor for subsequent changes. Duplicate submissions return the original receipt. Reject reuse of an ID with different content.

Preserve causality. If three offline edits build on each other, send the chain with parent operation IDs or send a compacted final state with edit stamps for the changed ranges and the original base. Do not replay stale whole documents against a new head. Acknowledging operation 184 must never discard draft 185. Map remaining local edits, selections and undo state over the accepted head. Feed echoed events through the same deduplication rules.

### Merge algorithm

Use the server as the authority for convergence. Git is history and replication. Browser clients do not run Git. Start with a tested three-way text merge and range metadata. A real-time collaboration service is unnecessary for this personal workspace.

1. If the incoming version is already known, return its receipt. If its parent is the current version, accept it as the next revision. Causally later edits supersede their ancestors even if a clock moved backward.
2. For concurrent edits, obtain the exact common base, current server text and incoming text. Compute changes relative to the base. Use line or paragraph boundaries first and refine overlaps with word or character differences when safe. Keep all non-overlapping changes even inside one paragraph. Deduplicate identical edits.
3. For genuine overlap only, compare the edit stamps of the competing changes to that range. Do not use the last edit time of the whole file, upload order, Git commit date or filesystem mtime as a substitute. Keep the later replacement. Treat conflicting insertions at the exact same boundary as one overlap. Keep identical insertions once.
4. Keep related structures coherent. For ambiguous edits to a single link destination, image reference, math expression or fenced block, prefer one valid complete replacement of the smallest coherent unit over splicing broken delimiters. Preserve both originals.
5. Store both competing snapshots, the common base if available, the chosen result and a brief explanation in recovery history before acknowledgement. Carry forward winning per-range edit provenance for future merges. Generate one canonical revision. Broadcast it and let every device converge.
6. When an old base is missing, request the cached base from the device and validate its known hash. If no trustworthy base exists, archive both full versions and apply the deterministic later version as a fallback. Flag the fallback in history. Never silently discard an unknown-base document.

Track edit timestamps on the changed intervals or retain sufficient revision operations to reconstruct them. Correct device time using the last measured server offset when online. Record clock uncertainty and cap impossible future times relative to server receipt. For concurrent edits use a stable ordering such as normalized edit time, then stable device ID and operation sequence as a tie-breaker. Never let later delivery alone decide. Exact physical order cannot be guaranteed between disconnected clocks. Make ties deterministic and the losing content recoverable. Equivalent operations must converge regardless of delivery order. If a third change overlaps an already merged range, reconstruct the relevant common-base operations and compare original edit stamps rather than assigning a new timestamp to the entire merged result.

### Specific edge cases

| Situation | Required outcome |
| --- | --- |
| Laptop edits introduction, desktop edits conclusion | Preserve both, regardless of reconnect order |
| Both replace the same phrase | Use the later edit to that phrase. Retain the other version in history |
| Device A edits a title at 09:00 and footer at 11:00, B edits the title at 10:00 | B's title and A's footer survive. A's later footer cannot make its title win |
| Rename on A and content edit on B | Apply the edit to the same ID at its new path |
| Move to a new folder on A and rename on B | Merge independent parent and basename fields. Break cycles deterministically |
| Two different files acquire the same path | Preserve both IDs. Give one a stable short suffix, repair references and notify unobtrusively |
| Concurrent deletion and edit | Later deletion moves the item to recoverable trash. Later edit restores it. Preserve both events |
| Folder deleted while a child is edited | Restore required parents for a later surviving child, or use a visible Recovered folder if the path is occupied |
| Two attachments with the same name | Compare hashes. Deduplicate identical content. Preserve distinct blobs under unique names and fix the relevant links |
| Replies created offline in the same thread | Keep both by message ID. Order predictably. A newer reply reopens an older resolution |
| External file edit with an unknown timestamp | Use the best available observed time, mark it as estimated and preserve alternatives |
| Expired session during sync | Keep drafts on device, request sign-in and resume only for the same owner and vault |
| AI response arrives after its target changed | Leave current text editable and return a suggested revision for review |

### Example of overlapping edits

Start from this shared source.

```markdown
# Scoring

Threshold is 60%.
Reviewer is Alex.
```

At 09:00 UTC the laptop changes the threshold to 70%. At 10:00 UTC the desktop changes it to 75%. At 11:00 UTC the offline laptop changes only the reviewer to Sam. It uploads at 15:00 UTC. With synchronized clocks, both reconnect orders must yield exactly this text.

```markdown
# Scoring

Threshold is 75%.
Reviewer is Sam.
```

The 70% version is retrievable even if none of the intermediate states reached a Git commit. Restoring it is an ordinary new edit with a new timestamp. No history is rewritten.

## 7. Git, history and recovery

Initialize a local repository in the vault if none exists. Respect an existing repository, branch, ignored files and uncommitted user content. On first import inventory files and take a safe checkpoint. Do not discard work, rewrite existing history or modify global Git settings.

- **Daily behavior.** Save on the server immediately. Create a grouped commit after 2 minutes without writes or at least every 15 minutes during sustained activity. Make both configurable. Skip empty commits. Keep a multi-file operation together. Offer **Checkpoint now** and attempt a bounded flush on graceful shutdown.
- **Contents.** Track notes, attachments, stable path manifest and portable comments. Explicitly exclude secrets, credentials, sessions, chat transcripts by default, SQLite, temp files, caches, recovery blobs and logs. Stage only sanctioned vault paths. Handle empty folders via the manifest.
- **Inspection.** Show file history across moves, grouped commits, original edit times, actor, compare view and **Restore as new version**. Let the user recover a losing automatic merge, deleted item or previous attachment independently of Git grouping. Document configurable retention and do not purge unacknowledged drafts or required merge bases.
- **Remote off by default.** Configuration includes URL, branch, auth secret reference, sync mode, last success and retry. Preview what will be sent before the first push. Recommend a private remote. Never embed credentials in URLs, tree files or logs.
- **Backup mode.** Push grouped commits to a compatible remote. A divergent remote pauses backup only. Continue saving and committing locally. Offer explicit two-way integration. Never force-push to resolve divergence.
- **Two-way mode.** Fetch into isolated refs. For diverging histories find the merge base, materialize candidate blobs in a temporary location, validate paths and import changes through the same merge engine. Use per-edit metadata when available. For foreign commits use commit times only as estimated fallback with recovery. Build a clean result with both histories represented and attempt a normal push. Retry if the remote advanced. Do not run a conflicting pull in the live working tree.
- **Safety.** If the remote is unrelated, credentials expire, storage is full or the network is down, isolate the failure and show a usable retry action. Remote content must not change server configuration, execute hooks, add submodules or write symlinks. Use explicit Git arguments, allowed remote protocols and pinned host verification. Do not run commands constructed from filenames.
- **Backups.** Support full backup and restore using a consistent volume snapshot or a stopped container. Include recovery state and SQLite using a safe backup mechanism. Git history alone cannot restore private chats or revisions between commits.
## 8. Authentication and private data

The entire workspace is private. Anyone who can reach the domain should see only the sign-in screen and static application code until authenticated.

- Bootstrap one owner from a deployment secret or an interactive container command. No public signup, default password or permanently exposed setup endpoint. Hash passwords with Argon2id using a maintained implementation. Document a local admin reset procedure that revokes existing sessions.
- Use opaque server-side sessions with rotated identifiers, Secure, HttpOnly and appropriate SameSite cookies, expiration, revocation, login throttling, CSRF protection for mutations and origin validation. Trust forwarded headers only from the configured reverse proxy. Serve over HTTPS.
- Require authorization for every private route, attachment, thumbnail, search result, event stream, history entry and MCP operation. Never serve the vault as a static directory. Prevent traversal, encoded separators, symlink escapes, reserved paths, unsafe redirects and access to `.git`, private metadata or state. Use root-confined filesystem operations and validate destinations as well as sources.
- Apply a restrictive Content Security Policy and keep script execution separate from note rendering. Block cross-origin reads. Never let an image, HTML embed or diagram use the user's session to perform a write. Sanitize AI answers exactly like other Markdown.
- Clearly separate online authorization from trusted offline access. By default a shared browser keeps no persistent offline vault. Opting into trusted-device mode explains that cached text is accessible to someone with access to that browser profile. Remote revocation cannot instantly erase a disconnected cache. If offline unlock is required, use a separately protected local key and a vetted implementation. Do not claim that a hidden UI encrypts the cache.
- Never cache authenticated API responses in a general-purpose service-worker cache. Scope private storage to the server, vault and owner. On sign-out offer to sync or export pending edits before clearing local private data. Never silently discard drafts or expose one account's content to another. Support forgetting a device and revoking sessions.
- Avoid logging note bodies, user prompts, authorization headers, cookies, Git credentials and private URLs. Keep diagnostics to IDs, timings, error classes, counts and sizes. Enforce reasonable configurable upload limits and AI request budgets. No analytics or external fonts are needed.

## 9. Docker and Dokploy

Deliver a multi-stage Dockerfile, a minimal Compose file, `.dockerignore`, `.env.example` without secrets, migrations, and a health check. Build the frontend from its lockfile, embed the production assets in the Go binary and include Git, CA certificates and only necessary runtime tools. Run as a non-root user with write access to the data volume. Include an SSH client only if supporting SSH remotes.

Use this Compose configuration and implement the healthcheck subcommand. Keep the data mount stable across redeployments.

```yaml
services:
  workspace:
    build:
      context: .
    restart: unless-stopped
    expose:
      - "8080"
    environment:
      APP_ORIGIN: ${APP_ORIGIN:?set the public HTTPS origin}
      DATA_DIR: /data
      LISTEN_ADDR: "0.0.0.0:8080"
      OWNER_PASSWORD_HASH: ${OWNER_PASSWORD_HASH:?set the initial owner hash}
    volumes:
      - workspace_data:/data
    healthcheck:
      test: ["CMD", "/app/workspace", "healthcheck"]
      interval: 30s
      timeout: 5s
      retries: 3
volumes:
  workspace_data:
```

Preserve literal dollar signs in the password hash during Compose interpolation. Prefer a mounted secret where available. Treat the initial hash as bootstrap-only. Provide separate optional AI, MCP and remote settings. No external service is required to start the editor. For local development supply a loopback port mapping or development override.

Route the Dokploy domain over HTTPS to the workspace service on port 8080. Disable proxy buffering for streamed responses, align proxy and application upload limits, and preserve the data volume across redeployments. Run a single writer replica.
