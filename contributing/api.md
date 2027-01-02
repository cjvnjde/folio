# Folio HTTP API

This is the same-origin, single-owner API used by the editor. A session can read and change the whole vault. For scoped automation or strict revision checks, use [MCP](mcp.md), not an owner cookie. For a working client, see [Create, edit and replay a note](#create-edit-and-replay-a-note).

Every route is listed in [routes.go](../internal/server/routes.go), and the assistant's in [internal/ai/routes.go](../internal/ai/routes.go). Their JSON bodies are Go types: [vault items](../internal/vault/types.go), [sessions and sync](../internal/server/wire.go), [the Git status](../internal/backup/wire.go) and [the assistant](../internal/ai/wire.go). The [browser client](../web/src/api/) has a function for each route, with types generated from the Go ones, and the [sync client](../web/src/sync/exchange.ts) shows how to use them. Paths below are relative to the configured `APP_ORIGIN`, without a trailing slash.

## Headers and identity

- `GET /healthz` is public: `200`, empty body. It does not report vault, Git or AI state. All `/api/` routes except `POST /api/session` require a valid session.
- For every method other than `GET` and `HEAD`, including login and logout, send **both** `Origin: <exact APP_ORIGIN>` and `X-Folio: 1`. On reads, `Origin` may be absent but must match if supplied. No cross-origin browser API is offered. Use HTTPS except on loopback.
- Send UTF-8 `application/json` for JSON bodies. Use `multipart/form-data` for uploads. Do not put credentials in URLs. Use canonical paths with a single ID per `{id}` segment, not filenames. Encoded slashes, backslashes, NULs and unclean paths are rejected.
- In a browser, use same-origin `fetch` and let it send cookies and set `Origin`. The client's `request` adds `X-Folio`, sets the JSON content type except for `FormData`, disables caching and throws an `ApiError` with the numeric `status` for HTTP failures. Use `EventSource` for streams.
- JSON answers of 1,400 bytes or more come with `Content-Encoding: gzip` when the request accepts it **and** has `X-Folio: 1`, also for `GET`. Streams and attachments never do. [Why the header](security.md#access-and-sessions).
- Login sets `folio_session` (session cookie unless `remember: true`, then 30 days) and `folio_device` (365 days). Both have `Path=/`, `HttpOnly`, `SameSite=Strict` and `Secure` on HTTPS. Server sessions expire after 30 days without sliding renewal. The device cookie alone cannot authorize a request.

| Method and path | Body → result |
|---|---|
| `POST /api/session` | `{password: string, remember?: boolean}` (8 KiB body limit) → `Session` plus cookies. No username. |
| `GET /api/session` | → `Session`; check identity and sample the clock before pushing work. |
| `GET /api/push` | → `{key: string}`, the public key that a browser needs to subscribe to [notifications](ai-protocol.md#notifications). |
| `PUT /api/push` | `{endpoint: string, key: string, secret: string}` (8 KiB body limit), from the subscription of this browser → `204`. It takes the place of an earlier one of this device. Anything but an `https` address with valid keys → `422`. |
| `DELETE /api/push` | This device gets none any more → `204`. |
| `DELETE /api/session` | No body → `{"ok":true}`. Add `?all=1` to revoke all sessions instead of just this one. Clears the current session cookie, not the device cookie or offline data. |

```ts
type Session = {
  vaultId: string; ownerId: string; deviceId: string; vaultName: string
  serverTime: string; uploadLimit: number
  theme: 'system' | 'light' | 'dark'; vimMode: boolean; assets: string
  ai: {
    configured: boolean; endpoint: string; model: string; defaultEffort?: string; efforts?: Record<string, string>
    models: Record<string, string[]>; imageModel: string; imageModels: string[]; voiceModel: string; wordsModel: string
    prices?: Record<string, { read: number; written: number; cached?: number }>
    advanced?: { model: string; effort: string }; cheap?: { model: string; effort: string }
    providers?: { id: string; name: string; host: string; url?: string; protocol?: 'auto' | 'openai' | 'openrouter' | 'anthropic' | 'gemini'; resolvedProtocol?: 'auto' | 'openai' | 'openrouter' | 'anthropic' | 'gemini'; source: 'env' | 'settings'; hasKey?: boolean; local?: boolean; status: 'active' | 'duplicate' | 'key_missing' | 'blocked'; issue?: string }[]
    servers?: ServerInfo[]
    allServers?: ServerInfo[]
    secretsProtected?: boolean
    localHosts?: string[]
    canManage?: boolean
    windows?: Record<string, { size: number; room: number }>
    search?: SearchSettingsView
  }
}
type MCPToolInfo = { name: string; description?: string; readOnly?: boolean }
type ServerInfo = {
  id?: string; name: string; host: string; url?: string; source?: 'env' | 'settings'
  header?: string; allow?: string[]; tools?: MCPToolInfo[]; hasKey?: boolean; local?: boolean
  status?: 'active' | 'duplicate' | 'key_missing' | 'blocked'; issue?: string
}
```

`uploadLimit` is bytes. `trusted` in the React app is a local preference, **not** a session response field. Partition pending work by origin, vault, owner and device. After a `401`, sign in again and compare all four before sending any pending operation. Do not rewrite a queue to a new device ID.

## Reading the vault

TypeScript notation below describes JSON. `& Entry` means fields at the same level, not a nested `entry`. Timestamps are RFC 3339 strings with a zone; fractional seconds are allowed. Revisions, counters and cursors are integers, not strings like `r104`. Keep JavaScript-generated integers within the safe integer range.

```ts
type Entry = {
  id: string; path: string; kind: 'note' | 'folder' | 'asset'
  revision: number; hash: string; size: number; editedAt?: string
  width?: number; height?: number
  deleted?: boolean; trashGroup?: string; deletedAt?: string
}
type Document = Entry & { text: string; threads: Thread[] }
type Hit = { id: string; path: string; excerpt: string; from: number; page?: number; semantic?: boolean }
type Tag = { name: string; notes: string[] }
type Message = { id: string; author: string; text: string; at: string }
type Thread = {
  id: string; documentId: string; baseRevision: number
  from: number; to: number; quote: string; visible: string; prefix: string; suffix: string
  status: 'open' | 'resolved' | 'detached'; updatedAt: string; messages: Message[]
}
type Revision = Entry & {
  at: string; source: 'browser' | 'assistant' | 'task' | 'mcp' | 'git' | 'external' | 'cleanup'; actor: string; branchFrom?: number; merge?: string; alternative?: string; text?: string
}
type Receipt = Entry & { opId: string; cursor: number; merge?: string; text?: string }
type Page = { receipts: Receipt[]; cursor: number }
```

`id` stays stable across moves. `revision` belongs to one item; `cursor` orders changes across the vault. For files, `hash` is lowercase hexadecimal SHA-256 of the exact bytes and `size` is bytes. Neither tells you whether threads or the path changed. `editedAt` is when the content last changed, by the corrected clock of the device that changed it. Moves, comments and links that the server corrected after a move leave it alone, and an edit that arrives late never sets it back. A file that appears on the disk has the time of the file, and a folder the time when it was made. `width` and `height` are the pixels of a PNG, JPEG, GIF or WebP file, the way its orientation shows it. They are missing for every other file, and for a picture that can't be read. Treat missing `deleted` as false. `deletedAt` is when a deleted entry went to the trash. A deleted entry can have an opaque `trashGroup` shared by entries removed in the same operation. When previewing a folder restore, include only deleted descendants in the same group. Earlier tombstones can lack a group, so wait for the server to identify their restored descendants. Empty note text can be omitted from receipts and revisions; `Document.text` is always present. Neither receipts nor revisions contain thread snapshots.

| GET path | Response and behavior |
|---|---|
| `/api/tree` | `{entries: Entry[], cursor: number}`. Full snapshot including trash (tombstones) but excluding permanently deleted items, folders first, natural path order. Filter `deleted` for a live view. |
| `/api/files/{id}` | `Document` for a live entry. Folders and assets have empty text; use the asset route for bytes. Missing or deleted → `404`. |
| `/api/files/{id}/threads` | `Thread[]` for a live entry, including resolved and detached threads. |
| `/api/files/{id}/history?before=N&compact=1` | `Revision[]`, newest first, including history for trashed items. Omit `before` or use `0` for newest; otherwise only revisions **below** `N`. Continue with the last `revision` until `[]`. At most 30 rows and 16 MiB of combined text and alternatives per page. An attachment that is [text by its name](../internal/vault/text.go) has a `text` too, without a byte order mark. It is missing if the file is not valid UTF-8, holds a NUL or is over 4 MiB. For other bytes, use the asset route with a `revision`. A present `alternative` holds the text of a note or text attachment, including `""` when a competing edit cleared it. A restore records `branchFrom`, the revision chosen as its parent. Other revisions continue the previous revision. With `compact=1` the answer is `Version[]`, which is much smaller for a long text: `text` is only what differs from the text above it in the answer. The whole text is the first `sharedStart` code units of the text above, then `text`, then the last `sharedEnd` code units of the text above. Without these two numbers `text` is complete, as it always is in the first row. |
| `/api/search?q=term&folder=dir` | `Hit[]`. One hit per live note, indexed PDF or indexed document (these with `page` from 1: also the number of a slide, chapter, sheet, cell or section) ranked by match tier and BM25 + title/heading relevance. Purely lexical and offline-consistent ([same word rules](../web/src/sync/wordSearch.cases.json)). Optional folder ID or path includes its subtree. Blank or over 4,096 bytes after trimming → `[]`. |
| `/api/search/semantic?q=term&folder=dir` | `Hit[]`. Optional meaning-based hits (`semantic: true`) from stored embeddings when a semantic model is active and indexed. Returns `[]` when off, unready, blank, or over 4,096 bytes, and also when the provider fails. `GET /api/ai/search` has the reason then, in `index.queryError`. |
| `/api/tags` | `Tag[]`. Every tag in the text or the `tags` property of live notes, by name, with the IDs of the notes that use it. Tags that differ in case or in the [form of an accent](sync.md#names-and-texts-in-another-unicode-form) are one, with the most common spelling. A tag such as `trip/hiking` is listed as written; its notes are not repeated under `trip`. |
| `/api/tags/{name}` | `Hit[]`, by path: the first use in each live note of this tag or one nested in it, so `trip` includes `trip/hiking`. Send the name without `#` and keep its slashes. A tag from the properties points at the first line of text. An unknown name → `[]`. |
| `/api/files/{id}/links` | `{inbound: Hit[], outbound: Hit[]}`. Inbound hits identify the referring note; outbound hits identify the target. Excerpt and offset refer to the link in its **source**. An unknown ID can yield empty arrays. |
| `/api/files/{id}/zip` | A ZIP download, not JSON: the note, the files it refers to, the notes it links to and the files of those. Links in linked notes to further notes are not followed. Entries keep their vault paths and exact bytes. Comments, history and page icons are not included. Not a live note → `404`. If a file cannot be read, the connection breaks off. |
| `/api/changes?after=N` | `Page` of changes strictly after the required nonnegative cursor. See below. |
| `/api/events` | Authenticated `text/event-stream` invalidations, not document data. |

`POST /api/documents` reads many notes with one request and changes nothing: `{ids: string[]}` with 1–100 IDs (64 KiB body limit) → `Document[]` in the order of the request. Items that are missing or in the trash are left out. An answer ends early after 1 MiB of note text: ask again for the IDs after the last document. `[]` means that none of them is live.

Offsets count UTF-16 code units from zero in the exact saved source. `from` is inclusive, `to` exclusive. Preserve CRLF (two units) and never split a surrogate pair.

### Pulling without skipping changes

1. Store `/api/tree` entries and cursor together. Fetch live documents by ID as needed, or [many at once](#reading-the-vault). A document can already be newer than that snapshot.
2. Request `/api/changes?after=<stored cursor>` (`0` starts at the beginning). Apply `receipts` in ascending cursor order, replacing metadata by `id`, honoring tombstones and refreshing changed cached documents, including thread-only changes. Keep local drafts separate.
3. Persist the applied page and its cursor together. A nonempty page ends at the last receipt's cursor. Continue until `receipts` is empty, when the cursor is unchanged. A short page is not the end: the server stops at 100 receipts. These receipts have no `text`: compare `hash` with your copy and read the note again if it differs.
4. On `410` (cursor ahead of the server or predating a permanent deletion), a gap or a non-advancing nonempty page, compare a fresh tree with the local manifest. Remove missing entries and their cached contents, preserving the outbox and pending bytes. A cursor alone cannot identify a different vault.

**Do not advance the pull cursor from a POST.** A write can cause other revisions, such as new parents, renamed children and rewritten links. Their `implicit:` receipts precede the explicit one in the feed. A POST can also skip unrelated writes or replay an older receipt.

`/api/events` sends `data: {}` on connection and on notifications, plus `: keepalive` comments every 20 seconds. Named `canvas` events ask the browser to [draw for an agent](#git-ai-and-tools). A named `tasks` event tells that a scheduled task started, ended or was switched: ask `GET /api/ai/tasks` again. A named `chats` event does the same for `GET /api/ai/chats`, when a chat started, got an answer or another name, or was deleted. A named `sizes` event tells that a [block got another size](#sizes-of-blocks), a named `folds` event that a [section was collapsed or opened](#collapsed-sections), and a named `state` event that the owner [did something in the app](#how-the-app-was-left). Notifications can coalesce. Pull on connection, notification and reconnect; there is no replay via `Last-Event-ID` on this stream. The server rechecks the session while streaming. After a disconnect, check `/api/session` if reconnecting fails. See [Sync and recovery](sync.md) for client state and merge behavior.

## Writing operations

`POST /api/sync` takes `{operations: Operation[]}` and returns `Page`. Send **1–100** operations and at most **32 MiB of encoded JSON**. The browser batches up to 50, normally splitting near 8,000,000 serialized JS characters, and sends attachments separately before references to them. Measure actual request bytes, including escaping and any repeated base text.

```ts
type Operation = {
  opId: string; deviceId: string; deviceSequence: number; entityId: string
  kind: 'create' | 'edit' | 'move' | 'trash' | 'restore' | 'thread' | 'asset'
  baseRevision: number; editedAt: string; clockOffsetMs?: number; parentOpId?: string
  fileKind?: Entry['kind']; path?: string; text?: string; baseText?: string
  thread?: Thread; editMessageId?: string; deleteThread?: boolean; restoreRevision?: number; assisted?: boolean; seen?: number
}
```

This is the shape to send, not a guarantee that the decoder requires every field. In particular, missing `text` means **empty**, not “leave unchanged.”

- Allocate a globally unique `opId` per intent (nonempty, at most 512 bytes, not prefixed `implicit:`). Use IDs matching `^[A-Za-z0-9_-]{1,128}$` for `entityId` and thread IDs. A random UUID works for all three. Use a fresh entity ID for each new item, even when reusing a trashed name.
- Send the session `deviceId` or omit it to let the server fill it. A different nonempty value is rejected. Assign increasing `deviceSequence` values in local edit order. Sequence is a merge input, not the retry key. Use the actual edit time, not the reconnect time. `clockOffsetMs` is server minus device time; the browser estimates it from `serverTime` minus the request midpoint. Offsets beyond ±24 hours are ignored; times more than a minute ahead are reset to receipt time.
- `baseRevision` and `restoreRevision` are nonnegative. Use the revision actually edited. For unsynced successors, `parentOpId` takes precedence and refers to the same device and entity's already submitted operation, **as submitted**, not its merged result. Send parents first. Optional `baseText` must match a known base exactly. It does not establish a trusted revision if the server lacks one. Without a trusted base, edits can be decided as whole versions by edit time.
- Send `seen`, the `cursor` of the files that the client showed when the owner made the change. The server then knows which file or folder a path means that was renamed since, in a link as well as in `path`. Without it, the server uses the cursor of `baseRevision`, and a link in a new note to a renamed file stays dead. Keep the value when you send an operation again.
- Set `assisted` when the assistant proposed the change. The revision then has the source `assistant` instead of `browser`, and a [scheduled task](ai-protocol.md#scheduled-tasks) that it changes waits for the owner.
- Vault paths are UTF-8 relative paths with `/` separators, at most 4,095 bytes total and 255 bytes per component. No empty or dot-prefixed components, backslashes, colons or control characters. A URL-decoded component must not start with a dot or contain a slash or backslash. Send literal names in JSON, not URL-encoded paths. Notes require a `.md` extension (case insensitive); assets cannot have it. Note text and base text must be valid UTF-8 without NUL, each at most 4 MiB; the merged result must also fit.

| `kind` | Fields and effect |
|---|---|
| `create` | New `entityId`, `baseRevision: 0`, no parent operation, `path`, `fileKind: "note"` (default) with full `text`, or `fileKind: "folder"`. Missing parent folders can be created automatically. Name collisions can produce a suffixed path. |
| `edit` | Existing note, full new `text`, optionally `baseText` and the path seen while editing. Does not rename. Concurrent edits can merge or compete with a deletion. |
| `move` | Destination `path` including final name. Retains kind. Can update descendant paths and links in other notes. |
| `trash` | Marks the entry deleted; folders can affect descendants. The server keeps trash for 30 days unless cleared sooner. |
| `restore` | Without a positive `restoreRevision`, revive a trashed entry. With one, reapply that revision's note or asset content as a new change. Not a rollback of name, location, comments or the vault. |
| `thread` | Supply `thread` for a note, anchored to the operation's base. Creates or updates the thread and advances the note revision. |
| `asset` | Multipart only, **not** accepted in `/api/sync`. See below. |

`POST /api/files/{id}/restore` is a shortcut: send one `Operation` (8 KiB maximum), not an array. The server sets `kind` and `entityId` from the route and returns a single `Receipt`.

`DELETE /api/trash` takes no body and returns `{"ok":true}` even if the trash was empty. It permanently removes **all** items currently in the trash, their revision history, comments and page chat. It does not delete live attachments. See [daily cleanup](sync.md#trash-and-daily-cleanup). After any permanent deletion, `/api/changes` returns `410` for older cursors; get a new tree rather than restarting from zero. Purged IDs cannot be reused or restored.

For a new or moved anchor, send a nonempty `quote` equal to the exact source slice, plus `visible`, `prefix` and `suffix`. `documentId` must match the note if nonempty. The thread needs at least one message with a nonempty ID (up to 256 bytes), author and nonblank text. Messages merge by ID. To edit a user message, include its replacement and set `editMessageId` to its ID. To delete the discussion, send its thread with `deleteThread: true`; late replies cannot revive that ID. An uncertain anchor becomes `detached`. Read the document again for canonical threads.

### Receipts, failures and retries

Operations run sequentially, **not as an atomic request**. Success returns one explicit receipt per input, in order, plus the maximum of those receipt cursors. Verify count and `opId` before acknowledging the queue. Use the receipt's `id`, `path`, `revision`, `hash` and `deleted`, not assumptions about the submitted values. `merge` is human-readable when present, not a machine status. A stale base can yield `200` with merged or retained content, not `409`. Inspect history for alternatives.

An operation error stops the batch. Its JSON response contains `error`, `failedOpId`, `receipts` for the committed prefix and optional `purged: true` when the failed entity ID has been permanently retired. Verify the receipt IDs against the submitted prefix and the failed ID against the next operation. A malformed request or dropped connection may leave the outcome unknown. Retry unchanged operations with their original IDs, identity, timestamps, base and attachment bytes. Identical replays return the original receipt while retained. Reusing an operation ID with different input gives 422 while the receipt exists. A recovered note requires a new entity ID and fresh operation IDs. See [recovery](sync.md#delivery-and-causality).

## Attachments

`POST /api/assets` takes a multipart form and returns one `Receipt`:

- `operation`: JSON string for an `Operation`; the route forces `kind: "asset"`. For a new file send a fresh ID, `path`, `baseRevision: 0` and no `parentOpId`. To replace an asset, use its canonical ID and known revision or a parent operation. The server [merges](sync.md#how-the-server-combines-canvases) concurrent replacements of an `.excalidraw` file or a [text file](sync.md#how-the-server-combines-text-files), so `hash` in the receipt can differ from what was sent. Use `move` for renaming.
- `file`: binary file part with a filename. The operation path, not the multipart filename or MIME type, names a new asset. Let `FormData` set the boundary. File bytes cannot exceed `Session.uploadLimit` (`UPLOAD_LIMIT_MIB`, default 64, range 1–512); the whole form is capped at that limit plus 1 MiB.

An upload may take up to an hour. `413` means that the file is too large and `400` that the form is not usable. After a `500`, the bytes did not arrive or could not be stored: send the same operation and file again. When the vault refuses the operation, the answer names it as for a batch: `error`, `failedOpId` and, for a file that was permanently deleted, `purged: true`.

An upload to the same live path with identical bytes under a fresh ID can return the existing asset's ID. Use the receipt's canonical identity and path for subsequent references. A distinct file at an occupied name can receive a suffix. Save the bytes before publishing Markdown links.

`GET /api/assets/{id}` returns live asset bytes; `HEAD` gets headers. With `?revision=N` it returns the bytes of that revision, also for an asset in the trash: an unknown one → `404`, and anything but a positive number → `400`. `ETag` is the quoted content hash. Conditional and byte-range requests are supported (for example `Range: bytes=0-1023` → `206` when satisfiable; `304` for an unchanged conditional read; `416` for an unsatisfiable range). Only JPEG/JPG, GIF, PNG, WebP, AVIF, MP3, M4A, AAC, WAV, OGG, OGA, OPUS, FLAC, MP4, M4V, MOV, WebM and OGV extensions are served inline. Other types, including SVG, or any request with `?download` use `application/octet-stream` and attachment disposition. These are private routes, unrelated to public app bundles under `/assets/`.

Two more routes show what is in a Word, Excel, PowerPoint or EPUB file. They come from the same readers as the text for the search and the assistant ([internal/document/look.go](../internal/document/look.go)), and nothing of it is kept:

- `GET /api/assets/{id}/document` returns a `DocumentView`: `{format, title?, parts}`. A part is a slide, a chapter, a sheet, or what is below a heading of a Word file. Its place in `parts`, from 1, is the `page` of a search hit. `html` and `notes` have only plain elements, without styles, scripts or addresses other than `http(s)` and `mailto`, but the browser still checks them like the HTML of a note. The `src` of a picture is its name in the file. A sheet has `columns` and `rows` instead, and `more` when it has more than those. A file that needs a password, is damaged, too large or of another kind → `422` with a message for the owner.
- `GET /api/assets/{id}/picture?name=…` returns a picture in the file by that name. Only PNG, JPEG, GIF, WebP and BMP are sent, judged by their bytes. Anything else → `404`.

## Words and dictionaries of the spell check

The browser [checks the spelling](architecture.md#inside-the-editor). The server only keeps the words that the owner added to the dictionary, and the dictionaries that the owner uploaded, for all devices.

| Route | Result |
|---|---|
| `GET /api/words` | `{words: string[]}`, sorted. |
| `POST /api/words` | `{add?: string[], remove?: string[]}` (1 MiB body limit) → the new `{words: string[]}`. Adding a word twice or removing an unknown one changes nothing, so a request can be repeated. Anything but single words of 1–60 characters → `422`, and nothing changes. |
| `GET /api/dictionaries` | `{id: string, name: string}[]`, by name. |
| `POST /api/dictionaries` | `{name: string, rules: string, words: string}` (64 MiB body limit) → `{id, name}`. `rules` is the `.aff` file of a Hunspell dictionary and `words` its `.dic` file, both as UTF-8, also in their `SET` line: the browser converts older ones. The ID comes from the files. The same files again only change the name, so a request can be repeated. A name must have 1–60 characters, or → `422`. |
| `GET /api/dictionaries/{id}` | `{rules: string, words: string}`. They never change for an ID, so a trusted browser keeps them. Removed → `404`. |
| `DELETE /api/dictionaries/{id}` | `{ok: true}`, also when it was removed before. |

## Sizes of blocks

How large the owner made pictures, tables and other blocks is not in the Markdown. The server only keeps the sizes for all devices. The browser [finds the block of each](sync.md#sizes-of-blocks). The server changes a place itself only when a file has another name.

| Route | Result |
|---|---|
| `GET /api/sizes?after=N` | `{sizes: KeptSize[], cursor: number}`: what changed after a cursor that an earlier answer gave, in that order. `0` gives all. So does a cursor that is ahead, which comes from before a backup was restored: the answer then has a lower one. |
| `POST /api/sizes` | `{changes: KeptSize[]}` (4 MiB body limit) → `{ok: true}`. The last change of a size counts. The same one again changes nothing, so a request can be repeated. When one of them isn't valid → `422`, and nothing changes. |

A `KeptSize` has the ID of its note or file as `entry`, and an `id` that the browser makes up for the size. With `place` and `size` it chooses a size. With only a `place` it says where the block is now, and keeps the size, unless that was taken away meanwhile. With neither, the block has its own size again, and `GET` tells this to the devices that ask with a cursor. When an item is deleted for good, its sizes go too, and later ones are ignored.

## Collapsed sections

What the owner collapsed is not in the Markdown either. The server only keeps it for all devices. The browser and the server [find the sections](sync.md#collapsed-sections) in the text.

| Route | Result |
|---|---|
| `GET /api/folds` | `{folds: KeptFold[], cursor: number}`: all sections that show other than their Markdown says. |
| `GET /api/folds?after=N` | The same for what changed after a cursor that an earlier answer gave, in that order. A cursor that is ahead comes from before a backup was restored: the answer then has a lower one, and all sections. |
| `POST /api/folds` | `{changes: KeptFold[]}` (1 MiB body limit) → `{ok: true}`. The last change of a section counts. The same one again changes nothing, so a request can be repeated. When one of them isn't valid → `422`, and nothing changes. |

A `KeptFold` has the ID of its note as `entry`, and the key of a `section`. `turned` tells whether the section shows other than its Markdown says: a heading that is collapsed, a collapsible block that was opened, or long code that shows all of its lines. When a note is deleted for good, its folds go too, and later ones are ignored.

## How the app was left

Which folders are open, where the chat of a note is, how far a note was read, and the settings of the app are the same on all devices. The server keeps them, but only the browser [knows what they mean](sync.md#how-the-app-was-left).

| Route | Result |
|---|---|
| `GET /api/state` | `{state: KeptState[], cursor: number}`: all that has a value. |
| `GET /api/state?after=N` | The same for what changed after a cursor that an earlier answer gave, in that order. One without a `value` was taken away. A cursor that is ahead comes from before a backup was restored: the answer then has a lower one, and everything. |
| `POST /api/state` | `{changes: StateChange[]}` (4 MiB body limit) → `{ok: true}`. The same value again changes nothing, so a request can be repeated. When one of them isn't valid → `422`, and nothing changes. |

A `KeptState` has a `name`, a `value` of up to 64 KiB, which is JSON, and an `entry`: the ID of the file or folder that it belongs to, or nothing. A `StateChange` also has an `age`: how many milliseconds ago it was chosen, so that the clocks of two devices don't have to agree.

The latest choice counts, not the one that arrives last. Only the changes of one device always count in the order in which they arrive. When a device sends an older choice, the later one gets a new cursor, and so that device hears of it. When an item is deleted for good, what belongs to it goes too, and later changes are ignored.

## Git, AI and tools

`GET /api/git/status` and `POST /api/git/sync` return the same status shape. The POST accepts `{"confirm":false}` (1 KiB maximum) and requests a checkpoint and configured remote sync. `200` with `needsConfirm: true` is **not** proof of a push. Review `preview`, including historical names, and the target before explicitly sending `{"confirm":true}`. If the head changes, review again. `remote` is the address that a push goes to, or empty without a valid one. `leftOut` lists what the last checkpoint doesn't have because of its name or an ignore rule, with a slash after a folder that is left out as a whole. `error` stays until a sync works again, and `errorSince` is when the first one failed. A sync that has started continues if the client disconnects, so after a dropped connection check `busy`, `lastSuccess` and `error` in the status instead of sending it again. On `409`, fetch status for the error. See [Git](git.md) for approval and recovery.

```ts
type GitStatus = {
  mode: 'local' | 'backup' | 'two-way'; branch: string; remote: string; remoteBranch: string
  busy: boolean; pending: boolean; lastCheckpoint: string; head: string; lastSuccess: string
  error: string; errorSince: string
  needsConfirm: boolean; preview: string[]; leftOut: string[]
  commits: { hash: string; at: string; subject: string }[]
}
```

See [AI runs and chat](ai-protocol.md) for exact request fields, event frames, replay and edit validation. These routes use the same session and mutation headers:

| Route | Result |
|---|---|
| `GET /api/ai/models` | Load the active providers' catalogs in parallel. `problems` has those that did not answer, and those that are turned off while a model of theirs is still chosen → `{config: Session['ai'], models: {id: string, providerId?: string, provider?: string, chat: boolean, image: boolean, voice: boolean, embedding?: boolean, decision?: boolean, levels?: string[], price?: {read: number, written: number, cached?: number}}[], problems?: {id: string, name: string, error: string}[]}`. |
| `PUT /api/ai/models` | `{model, models, defaultEffort?, efforts?, advanced?, cheap?, prices?, imageModel, imageModels, voiceModel?, wordsModel?, decisionModel?}` as in `Session.ai`. `advanced` and `cheap` are `{model, effort}`, and stay as they are when left out; an empty `model` takes the role away. Without `voiceModel` it stays as it is; an empty one turns voice off. `wordsModel` and `decisionModel` do the same for suggested words and decisions (accepts any native `decision` or `chat` model). `efforts` has the thinking level of each other chat model. Validate against reachable providers' live catalogs (preserving already-saved models on providers that are unreachable or turned off) and save → `Session.ai`. |
| `POST /api/ai/providers` | `{name, url, protocol?, key, password}`: add a Settings AI provider (optional `protocol`: `auto`, `openai`, `openrouter`, `anthropic`, or `gemini`; requires owner password, enforces public HTTPS or `LOCAL_HOSTS`, rejects duplicate names, encrypts key with AAD `(provider, id, url)`) → `Session.ai`. |
| `POST /api/ai/providers/test` | `{id?, url?, protocol?, key?, password?}`: test an existing provider (when `url` is empty, by `id`) or a draft/edited provider against its `/models` endpoint (password required when changing `url` or adding, and a new key unless the address is in `LOCAL_HOSTS`) → `{ok: boolean, count?: number, latencyMs?: number, error?: string}`. |
| `PUT /api/ai/providers/{id}` | `{name, url, protocol?, key?, password?}`: edit a Settings AI provider. Renaming or rotating the key for the same URL needs no password; changing `url` requires the owner `password` and a new `key` (optional for an address in `LOCAL_HOSTS`), deletes the old key, and prunes that provider's saved models (so does a `protocol` that differs from the one in use; `auto` counts as what it finds) → `Session.ai`. |
| `DELETE /api/ai/providers/{id}` | Remove a Settings AI provider and prune its saved models → `Session.ai`. |
| `POST /api/ai/servers` | `{name, url, token?, header?, allow?, password}`: add a Settings MCP server (requires owner password, enforces public HTTPS or `LOCAL_HOSTS`, rejects duplicate names) → `Session.ai`. |
| `POST /api/ai/servers/test` | `{id?, name?, url?, token?, header?, password?}`: test an existing MCP server (when `url` is empty, by `id` or `name`) or a draft/edited server via initialize and `tools/list` (password required when changing `url`/`header` or adding; never reuses stored token on a changed `url`; updates cached server tools when testing an existing server) → `{ok: boolean, count?: number, latencyMs?: number, error?: string, tools?: MCPToolInfo[]}`. |
| `PUT /api/ai/servers/{id}` | `{name, url, token?, clearToken?, header?, allow?, password?}`: edit a Settings MCP server. The saved token stays until a new one comes or `clearToken` removes it. Changing `url`, `header`, or `allow` requires the owner `password`; changing `url` never reuses the previous token → `Session.ai`. |
| `DELETE /api/ai/servers/{id}` | Remove a Settings MCP server → `Session.ai`. |
| `GET /api/ai/search` | Current web, paper, and vault semantic search settings plus offline/semantic index status → `{settings: SearchSettingsView, index: SearchIndexStatus}`. `webIssue` and `papersIssue` say why saved keys can't be used, for example after a change of `SECRETS_KEY`. |
| `PUT /api/ai/search` | Update web search provider/URL/key/OpenRouter options, paper search toggle/keys, or semantic embedding model (owner password required when adding/changing search keys or URLs; env vars take precedence and `AI_SEARCH_URL=off` stays a hard kill-switch; `clearOpenAlexKey` and `clearS2Key` remove a key, and another `webBackend` drops the web key) → `{settings, index, config}`. |
| `POST /api/ai/search/test` | `{kind: 'web' | 'papers', ...}`: run one cheap verification query against the saved or draft web/paper search backend → `{ok, count?, latencyMs?, error?}`. |
| `GET /api/ai/search/estimate` | How much text an index for `?model=...` would send now, and about what that costs in US dollars, or no `cost` when nobody knows the price (`?force=1` counts what is stored too) → `{files, tokens, cost?, local?}`. |
| `POST /api/ai/search/reindex` | Start background semantic indexing, or go on after an error or a pause (`?force=1` embeds every file again, and the old vectors of each stay until then) → `SearchIndexStatus`. |
| `DELETE /api/ai/search/reindex` | Stop semantic indexing. It stays `paused`, also after a restart, until `POST` or another model → `SearchIndexStatus`. |
| `DELETE /api/ai/search/index` | Clear stored derived embeddings for `?model=...` (or all models if omitted). Those of the configured model leave it `paused` → `SearchIndexStatus`. |
| `GET /api/ai/personal` | The [instructions and memory](ai-protocol.md#instructions-and-memory) of the owner → `{instructions: string, remember: boolean, askFirst: boolean, memories: {id: string, text: string, details?: string, at: string}[]}`, the oldest line first. |
| `PUT /api/ai/personal` | `{instructions?: string, remember?: boolean, askFirst?: boolean}`; what is left out stays → like `GET`. With `askFirst`, the assistant [asks before a change in an MCP server](ai-protocol.md#other-mcp-servers), and only the owner turns on tasks. Instructions over 4,000 characters return 400. |
| `PUT /api/ai/memories/{id}` | `{text: string, details?: string}`, up to 300 and 4,000 characters, adds a line with an ID of your choice or changes it → `{id, text, details?, at}`. Details that are left out stay as they are, and empty ones are removed. Returns 409 when there are 200 lines. |
| `DELETE /api/ai/memories/{id}` | Forget a line → `204`, also when it is gone already. |
| `GET /api/ai/icons/{site}` | The icon of a site that an answer [cites](ai-protocol.md#sources), by its host name → the picture. Returns 404 for a site without one. |
| `POST /api/ai/emoji` | `{query: string}`, up to 200 characters → `{emoji: string[]}`. The chat model [suggests emoji](ai-protocol.md#suggest-emoji) for a page icon from the query alone. |
| `POST /api/ai/words` | `{title: string, before: string, after: string}`, the text around the caret, together up to 12 KiB, and a title up to 1 KiB → `{words: string}`, what [could come next](ai-protocol.md#suggest-the-next-words) with the space in front of it, or empty. |
| `POST /api/ai/images` | `{prompt: string, model?: string}`, up to 12 MiB → raw PNG or JPEG bytes of [one image](ai-protocol.md#generate-one-image). Upload separately to save. |
| `POST /api/ai/transcripts` | Multipart form with one `file` up to 25 MiB, whose extension tells the format → `{text: string}`. The voice model [writes down](ai-protocol.md#transcribe-a-recording) what is said. |
| `POST /api/ai/runs` | [Scoped request](ai-protocol.md#folio-http-protocol) up to 12 MiB. `documentId` names the live note or [folder](ai-protocol.md#chats-in-a-folder) that the chat belongs to, or is omitted for a standalone chat. Optional `passages: {id: number, image?: boolean, from: number, to: number, quote: string, file?: string, page?: number, place?: string, note?: string, frame?: {x: number, y: number, width: number, height: number}}[]` for [what the message points at](ai-protocol.md#what-a-message-points-at) in notes or in files (up to 16, mutually exclusive with `selection` and `threadId`), `pageId: string` for the note that is open [beside the chat](ai-protocol.md#a-chat-beside-the-notes), if that is not the one of the chat, `open: {id: string, page?: number, selected?: string}` for the file that covers the note, `autoIds: string[]` for on-demand reads, `contextIds: string[]` for immediate content and `linkIds: string[]` for metadata only (six distinct files combined), `servers: string[]` for mentioned MCP servers, and `skills: string[]` (up to 16) for skills explicitly invoked with `/` → `{id: string}`. `picture: {id: string, hash: string, marks?: PlacedMark[]}` makes it a [comment on a picture](ai-protocol.md#image-comments), and `newPicture: {format?: string, from: number, to: number, before?: string, after?: string}` paints a [picture into the note](ai-protocol.md#a-picture-for-a-note). `joined: string[]` names the [messages that waited](ai-protocol.md#messages-that-wait) and that it is made of. With it, the answer has `sent: string[]` when the server has started this run itself. |
| `GET /api/ai/runs` | The runs that work now, and those that failed in the last seven days and can go on → `{id, documentId?, pageId?, threadId?, conversationId?, prompt, passages?, open?, newPicture?, after?, joined?, at, error?}[]`. Without `documentId`, it is a [chat without a note](ai-protocol.md#chats-without-a-note); with a folder's ID, a [chat in a folder](ai-protocol.md#chats-in-a-folder). |
| `GET /api/ai/runs/{id}/events` | SSE; `Last-Event-ID` resumes this run only, not the vault feed. With `?watching`, the server doesn't expect this browser to [make the changes](ai-protocol.md#how-a-change-is-made). |
| `GET /api/ai/events` | The same for [several runs](ai-protocol.md#3-reconnect-stop-or-retry), up to 64: `?run=ID` and `?watch=ID`, each with `,LAST-EVENT-ID` to go on. The name of an event is the ID of its run. |
| `POST /api/ai/runs/{id}/messages` | `{id: string, prompt: string}` [adds to the message](ai-protocol.md#adding-to-a-message) of a run that works in a chat → `{ok: true}`. The same `id` counts once. Returns 409 when the answer is already there. |
| `PUT /api/ai/runs/{id}/next` | Keep the [message that waits](ai-protocol.md#messages-that-wait) for this run, in place of the one before: a run request with `joined`, without `text`, `hash` and `baseRevision` → `204`. Returns 404 when it is too late. |
| `DELETE /api/ai/runs/{id}/next` | Nothing waits any more → `204`, also when nothing did. |
| `POST /api/ai/runs/{id}/changes` | Who makes the changes of a finished run? `{by: string}` takes them for this browser → `{taken: true}`, also when the same name asks again. `{}` lets the server save them, and `{watching: true}` does so once no other browser wants them. `{by, back: true}` gives back what this name took, so that the server saves it, and with `begun: true` only what is not in the vault yet. Then, and when somebody else had them already → `{outcome?: string, error?: string}`. The `error` says why the server left something out, as long as it knows the run. |
| `PUT /api/ai/runs/{id}/canvas/{call}` | Answer a `canvas` event of a run with a `CanvasResult`, up to 12 MiB → `{ok: true}`. The run [waits up to 45 seconds](ai-protocol.md#canvases) for it. Returns 404 when it doesn't wait for this call. |
| `PUT /api/ai/runs/{id}/questions/{question}` | Answer a `question` event: [what the assistant asks the owner](ai-protocol.md#questions-to-the-owner). One of `{chosen: string[], words?: string}`, `{fields: Record<string, {chosen?: string[], value?: string}>}`, `{words: string}`, `{set: string}` and `{decide: true}` → `{ok: true}`. Returns 400 when it doesn't fit the question, and 404 when the run doesn't wait for it. |
| `PUT /api/ai/runs/{id}/calls/{call}` | `{allow: boolean}` answers an `ask` event: may the run [make this call to an MCP server](ai-protocol.md#other-mcp-servers)? → `{ok: true}`. Returns 404 when it doesn't wait for this call. |
| `PUT /api/canvas/{call}` | Answer a `canvas` event of `/api/events` with a `CanvasResult`, up to 32 MiB → `{ok: true}`. Returns 404 when nobody waits for this call anymore. |
| `PUT /api/ai/runs/{id}/outcome` | Report `{"outcome":"applied"}`, `{"outcome":"skipped"}` or `{"outcome":"partial"}` for a page edit. Returns the same JSON. Invalid values return 400. Missing proposals or conflicting confirmations return 409. |
| `PUT /api/ai/runs/{id}/seen` | The owner is in front of a page that shows how far this run is, so no [notification](ai-protocol.md#notifications) has to tell them → `204`, also for a run that is gone. No body. |
| `POST /api/ai/runs/{id}/continue` | Let a run that failed go on from its last step → `{id}`. No body. 404 when it is no longer there. |
| `DELETE /api/ai/runs/{id}` | Stop a run, give up changes that nobody saved yet, or forget the error of a failed one → `204`. Closing the stream alone does not cancel it. |
| `GET /api/ai/tasks` | Every [scheduled task](ai-protocol.md#scheduled-tasks) → `{tasks: Task[], now: string, zone: string, askFirst?: true}`, with the time and the time zone of the server, and whether the owner wants to be asked first. `Task` is in [wire.go](../internal/ai/wire.go). |
| `PUT /api/ai/tasks/{id}` | `{on: boolean, hash?: string, allow?: {server: string, tool: string}[]}` turns the task in a note on or off → `Task`. To turn it on, `hash` must be the one of the note, or it returns 409. `allow` lists the tools that may change something during a run, for an owner who wants to be asked first. |
| `GET /api/ai/tasks/{id}/tools` | Asks the MCP servers of a task for their tools that may change something → `{tools: {server: string, tool: string, description?: string}[], problems?: Record<string, string>}`. |
| `POST /api/ai/tasks/{id}/run` | Run a task now that is on → `Task`. Returns 409 when it is off, paused or running already, and 429 when too much else runs. |
| `GET /api/ai/chats` | All [chats](ai-protocol.md#chats-without-a-note), the latest first → `{chats: {id, documentId?, folder?, title, at, running?, asks?, unanswered?, excerpt?}[], more?: boolean}`. One that is `unanswered` has no messages yet and can't get a name. `search` keeps those that have all its words in the name, in the path of the note or folder, or in one message, and `excerpt` shows where. `kind` is `own` for chats without a note, `folder` for [chats in a folder](ai-protocol.md#chats-in-a-folder), or `note` for chats in notes. Optional `limit` (up to 200, 100 by default) and `offset`. |
| `GET /api/ai/chats/{id}` | A chat without a note → like one entry of `GET /api/files/{id}/chat`. Without messages when nothing was said yet. |
| `PUT /api/ai/chats/{id}` | `{title: string}`, up to 120 characters, names any chat → `204`. An empty name brings back the start of its first message. Returns 404 for a chat without messages. |
| `DELETE /api/ai/chats/{id}` | Stop what the chat still works on, and delete it for good → `204`. Notes that it changed stay as they are. |
| `POST /api/ai/chats/{id}/compact` | `{focus?, after?, model?, reasoningEffort?}` manually summarizes the chat up to `after` (or its latest turn) while its provider cache is warm → `{messageId, summary, contextUsed?, contextLimit?, cost?, soFar?}`. Returns 409 if the chat is busy or already compacted, 404 if unknown. |
| `POST /api/ai/chats/{id}/handoff` | `{focus?, after?, model?, reasoningEffort?}` creates a new chat in the same scope (note, folder, or standalone) seeded with a distilled brief from the original conversation, leaving the original chat intact → `{conversation, documentId?, folder?}`. |
| `GET /api/files/{id}/chat` | `{id: string, title?: string, messages: Message[]}[]` for a live note or [folder](ai-protocol.md#chats-in-a-folder). User messages can include `passages` with the original IDs, offsets and quoted text for that turn, `pageId` with [another note](ai-protocol.md#a-chat-beside-the-notes) that they are about, `after` in [another version of a message](ai-protocol.md#versions-of-a-message), and `joined` with the IDs of [several messages that waited](ai-protocol.md#messages-that-wait). An answer has `activity` with what the assistant did for it. It has a `summary` when the chat was compacted up to there, `contextUsed` and `contextLimit` with the latest context occupancy, and `tasks` with the paths of the scheduled tasks that it wrote. Optional `limit` (1–200, omitted means all) and nonnegative `offset` count conversations. |
| `GET /api/files/{id}/chat/edits` | `{[messageId: string]: {from, to, expected, replacement}[]}`: what answers to comments changed in the text of a live note. An answer in a chat has it in its `activity`. See [page chat](ai-protocol.md#page-chat). |
| `GET /api/files/{id}/chat/activity` | `{[messageId: string]: Activity[]}`: what the assistant did for its answers to [comments](ai-protocol.md#comments). An answer in a chat has it in its `activity`. |

The event stream sends provisional `delta` text and `progress` labels. A progress label replaces provisional text. Use the terminal `reply` when `done` is true. With a successful page proposal, optional `edits` target the current editor and optional `actions` target the workspace. The browser must validate and save them through the usual file operations before reporting the outcome. A confirmed browser edit can still be waiting for sync.

```ts
type ProposedEdit = {from: number, to: number, expected: string, replacement: string, layout?: BlockLayout, size?: KeptSize}
type VaultAction = {
  kind: 'edit' | 'move' | 'create_note' | 'create_folder' | 'copy' | 'trash' | 'restore'
    | 'edit_file' | 'create_file' | 'edit_canvas' | 'create_canvas' | 'thread' | 'delete_thread' | 'icon' | 'fold' | 'resize'
  path: string        // where the file is at this point, after the actions before
  entry?: Entry       // the file, as the run saw it. Absent for one that an earlier action makes
  to?: string         // move
  text?: string       // create_note, create_file
  edits?: ProposedEdit[]  // edit, edit_file
  canvas?: CanvasEdit[]   // edit_canvas, create_canvas
  revision?: number   // restore this version instead of a file from Trash
  thread?: Thread     // the discussion as it should be, or the one to delete
  anchored?: boolean  // the thread is new or belongs to another passage now
  picture?: string    // icon: a PNG in base64. Absent when the note loses its picture
  folds?: Fold[]      // fold: sections to collapse or open
  sizes?: KeptSize[]  // resize: chosen block sizes of a note
}
type CanvasEdit = {id: string, remove?: string[], add?: Shape[], change?: Shape[]}
type CanvasCall = {id: string, entry?: Entry, revision?: number, edits?: CanvasEdit[], all?: boolean, saved?: boolean}
type CanvasResult = {error?: string, shapes?: Shape[], problems?: string[], picture?: string, file?: string}
```

For `edit_file`, the offsets count the text of the attachment without a byte order mark. For `copy`, `entry` is the attachment to copy. For `create_canvas`, it is a canvas to start from, if there is one. Apply the actions in their order.

A `canvas` event is a `CanvasCall`: how does this canvas look after these edits? Without an `entry`, it is a new one. A `revision` is the version of the file to start from, also of one in the trash. `all` asks for every shape and not only for those of the last edit. `picture` is a PNG in base64. An `error` goes to the model, which can correct the edit. `Shape` is in [wire.go](../internal/tools/wire.go). Nothing may be saved before the terminal event.

[Agents](mcp.md#canvases) draw through any browser. For them, `/api/events` sends `event: canvas` with a `CanvasCall` as its data to every connected browser. Answer with `PUT /api/canvas/{id}`; the first answer counts. `saved` asks for the file on the server, not the one that is open or changed on this device, and for the whole changed `file` as text, which the server saves.

Check the original `entry` identity, path, revision and hash. Apply each note's validated UTF-16 edits in one transaction. Send the outcome only for page turns that proposed changes. Replaying SSE frames must never replay a mutation. See the [assistant protocol](ai-protocol.md#folio-http-protocol).

Final run events can carry visual changes in `edits[].layout` (with a server-computed `edits[].size` fallback for closed notes) and `actions` of kind `resize`. Each targets the rendered block containing the exact `expected` excerpt at `from` and `to`, which are offsets in the text with all other edits of the answer. The server echoes `expected` as `replacement` for these edits. `BlockLayout` accepts optional pixel `width` (48–8192), `height` (32–8192), or relative `widthScale` and `heightScale` (0.1–10). Use `fullWidth: true` to follow the full editor width. It excludes `width` and `widthScale`. Use only one unit per axis. Give a picture or a diagram one axis, so that the browser can keep its shape. A row of pictures has only a height. A dynamic view has a width, and only a board has a height as well. Tables also accept `equalColumns: true` or `columnWidths` (one integer of 64–4096 pixels per column, up to 256). Use `reset: true` alone to clear sizing. The browser validates it and keeps the [sizes of the blocks](#sizes-of-blocks), and the server can save them directly when the note is not open.

Final run events can also carry browser-only UI actions in `ui?: UIAction[]` (from `control_app` in [ai/app.go](../internal/ai/app.go)): opening a note, file, folder, chat or dialog, jumping to a heading, line, quote, comment, PDF/document page or table cell, opening Find on screen, exporting a note as PDF, or changing layout, panels and appearance/editor preferences. They change nothing in the vault, are not written to `ai_unsaved`, and run in order only in the browser tab currently viewing that chat or note after any `edits` and `actions` succeed.

`/mcp` and its discovery routes use a separate authorization protocol. See [MCP](mcp.md) for transports, credentials, grants and tool schemas.

## HTTP errors

Normal JSON success is `200`. Application errors generally return `{"error":"…"}`. Branch on HTTP status; router, proxy and binary-serving errors need not be JSON. Unknown fields in a JSON body are an error (`400`), but not in the `operation` of an upload. Size limits apply to the request body, not just note text.

| Status | Meaning / response |
|---|---|
| `400` | Invalid path, JSON, cursor, count, fields or upload form. |
| `401` | Incorrect password, missing, revoked or expired session. Preserve drafts. |
| `403` | Origin mismatch or missing same-origin headers; checked before authentication. |
| `404` / `405` | Missing item, revision, run or route / unsupported method. |
| `409` | Revision or identity conflict (including create with a used entity ID), Git sync failure or AI conflict. Read current state before deciding what to do. |
| `410` | Pull cursor ahead of the vault or older than a permanent deletion. Refresh the manifest. |
| `413` | File, upload or JSON body too large. |
| `422` | Rejected vault operation, e.g. device mismatch, changed replay, unsafe path, invalid text, missing parent operation or bad anchor. The message says why. Sending the same operation again gives the same answer. |
| `429` | Login throttled after eight failed checks within one minute, shared across clients (`Retry-After: 60`), or too many active AI runs. |
| `500` / `502` / `503` | Fault while reading or writing the vault, e.g. a full disk, or AI history failure / image provider failure / unavailable owner, device, session or AI service, or a sync that the server's stop cut off. After a `500`, keep the operation and send it again unchanged. The server log has the cause. |

## Create, edit and replay a note

Use a **disposable local instance** at the default origin from the [quick start](development.md#run-folio), with no Git remote. Save this as `client.py` and run `python3 client.py` in a terminal (Python 3.9+, standard library only). It prompts without echo, keeps both cookies in memory and never puts the password on the command line. It checks the saved text and proves that replaying an edit does not create another revision. On success it trashes only the generated note and logs out. History and the tombstone remain; a failure may leave the note live.

```python
import getpass
import json
import uuid
from datetime import datetime, timezone
from http.cookiejar import CookieJar
from urllib.request import HTTPRedirectHandler, HTTPCookieProcessor, Request, build_opener

origin = 'http://127.0.0.1:8080'

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None

http = build_opener(NoRedirect(), HTTPCookieProcessor(CookieJar()))

def api(method, path, body=None):
    headers = {'Origin': origin, 'X-Folio': '1'}
    data = None
    if body is not None:
        headers['Content-Type'] = 'application/json'
        data = json.dumps(body).encode('utf-8')
    req = Request(origin + '/api/' + path, data=data, headers=headers, method=method)
    with http.open(req, timeout=15) as response:
        return json.load(response)

note = uuid.uuid4().hex
session = api('POST', 'session', {'password': getpass.getpass('Owner passphrase: ')})

def operation(seq, kind, base, **fields):
    return dict(opId=uuid.uuid4().hex, deviceId=session['deviceId'], deviceSequence=seq,
                entityId=note, kind=kind, baseRevision=base,
                editedAt=datetime.now(timezone.utc).isoformat(), **fields)

def send(op):
    receipt, = api('POST', 'sync', {'operations': [op]})['receipts']
    if receipt['opId'] != op['opId'] or receipt['id'] != note:
        raise RuntimeError('Unexpected receipt')
    return receipt

try:
    active = api('GET', 'session')
    if any(active[k] != session[k] for k in ('deviceId', 'vaultId', 'ownerId')):
        raise RuntimeError('Session changed')
    created = send(operation(1, 'create', 0, path='API-test-' + note + '.md',
                             fileKind='note', text='# Disposable\n'))
    print('Created', created['path'])
    doc = api('GET', 'files/' + note)
    edit = operation(2, 'edit', doc['revision'], baseText=doc['text'],
                     text=doc['text'] + '\nSecond line.\n')
    saved = send(edit)
    replay = send(edit)  # Same object, including opId and editedAt.
    current = api('GET', 'files/' + note)
    if (saved != replay or current['revision'] != doc['revision'] + 1
            or current['revision'] != saved['revision'] or current['text'] != edit['text']):
        raise RuntimeError('Unexpected edit or replay result')
    removed = send(operation(3, 'trash', current['revision']))
    if not removed.get('deleted'):
        raise RuntimeError('Note still live')
    print('Edit replayed once without another revision; test note trashed.')
finally:
    api('DELETE', 'session')
```
