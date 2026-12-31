# Offline work, sync and recovery

**Saved on device** means the browser has queued the change. **Synced** means this client completed an exchange with the server and has no pending work. Hover over the sidebar cloud to check the status. Touch screens show it in words beside the cloud, and screen readers hear when the device goes offline and is synced again. It highlights pending changes and shows their count while they cannot sync, such as offline. Neither state means a Git checkpoint exists, a remote push succeeded or another device has connected. The server decides the shared version. A browser never runs Git.

## Where it is in the code

The browser's part is in [web/src/sync](../web/src/sync/), and the rest of the app only knows the `Vault` of `types.ts`, which it gets from `useVault.ts`. A change goes through these files from top to bottom:

| File | What it does |
| --- | --- |
| `client.ts` | Ties all parts together, runs one pass of the exchange and holds what the page shows. Start reading here. |
| `openNote.ts`, `openAsset.ts`, `changes.ts` | Where changes come from: the note on the page, the open canvas or text file, and everything else, such as a move or an upload. |
| `localCopy.ts` | The vault as this page has it, and one order for all local work. Every change goes through its `append`. |
| `noteReader.ts`, `assetUrls.ts` | A note or an attachment to show: from this device, or from the server when it is not here. `useContent.ts` tells a part of the page when to load it again. `copyAsset.ts` makes a copy of an attachment. |
| `storage.ts` | Reads and writes IndexedDB: the outbox, the catalog, cached notes and bytes. It decides whether a change takes the place of an unsent one. `device.ts` removes what an earlier sign-in left. |
| `model.ts` | Rules without storage or requests: how waiting changes look on top of what the server had, and where comments go when the text changes. |
| `scheduler.ts`, `inTurn.ts` | When a pass runs and when it is tried again, and that only one tab at a time does it. |
| `exchange.ts`, `push.ts` | One pass: compare with the server, and send the outbox with what happens after a rejection. |
| `offlineCopy.ts` | Downloads what is missing on a trusted device, beside the passes. `fetchNotes.ts` gets many notes with each request, also for a pass. |
| `drawnSizes.ts` | How large blocks and pictures were when this device drew them, so that they [keep their place](architecture.md#inside-the-editor) while they load. It never leaves the device. |
| `blockSizes.ts`, `exchangeSizes.ts` | The [sizes of blocks](#sizes-of-blocks) on this device, and their exchange with the server at the end of a pass. |
| `folds.ts` | The same for [what is collapsed](#collapsed-sections). |
| `appState.ts` | [How the app was left](#how-the-app-was-left), such as the open folders and the settings, and its exchange. `useAppState.ts` is a part of it for a component. `earlierState.ts` brings over what older versions kept under other keys. |
| `deviceItems.ts` | Where the last three keep their things on this device. |
| `saveExport.ts` | Saves what the server doesn't have to a file, for **Export pending work**. |
| `health.ts` | What went wrong, and the one line about it in the sidebar. |
| `queries.ts`, `localIndex.ts`, `wordSearch.ts` | Search, tags and backlinks, from the server and from the notes on this device. The `*.cases.json` files are tests that the Go server has to pass too. |
| `testing.ts` | A server in memory for the tests of this folder. |

On the server, [internal/server/sync.go](../internal/server/sync.go) takes the operations and [internal/vault](../internal/vault/) applies them. The comment at the top of its `store.go` follows a change through the files. [sizes.go](../internal/server/sizes.go) keeps the sizes of blocks, and [another one](../internal/vault/sizes.go) in the vault moves them along with corrected links. The vault also keeps [what is collapsed](../internal/vault/folds.go), and [state.go](../internal/server/state.go) how the app was left.

## Before going offline

1. Use **Keep me signed in** (the default) on a private profile. Uncheck it on a shared machine: that tab holds private drafts and upload bytes only in memory, and signing in this way removes what an earlier sign-in kept on the device. If some of that never reached the server, the sign-in is refused. Sign in with the box checked to send it, then sign out.
2. Wait for **Synced**. After the first sync, notes, passage comments and attachments download in the background while you can already work. Later syncs fetch changes. An interrupted download goes on with the files that are still missing.
3. Let the production service worker install online over HTTPS or localhost. It caches the app shell, not private API responses. Test reopening `/` or a note URL and reading an attachment offline before traveling.

After installation the production app falls back to its cached shell on connection failure, an HTTP 502, 503 or 504 response, or a navigation taking over four seconds. A remembered profile also limits the initial session lookup to four seconds. The two waits can add up. A 401 still requires sign-in. Sync checks the live owner, device and vault before uploading drafts.

You can create, edit, rename, move, trash and restore items, comment on cached text and insert local attachments offline. Search and link navigation use locally available content; search and backlinks say **Only cached notes were searched.** when notes are missing. The search says it too when there are PDFs or other documents, because only the server has their text. While the server can be reached it answers them, and the device looks only into the notes with changes that it has yet to send. Looking through all notes on the device happens in slices of about 10 ms, so the page never waits for it, and stops when nobody waits for the result. Version history requires the server. Passage comments sync with notes; [private page chat and AI requests](ai-protocol.md) are separate.

### What survives a reload

A trusted browser remembers session metadata in local storage. IndexedDB, scoped to the origin, owner and vault, holds the catalog, change cursor, clock offset, downloaded documents and threads, pins, blobs, private data and ordered outbox. A queued edit **is** its draft. A single strict-durability transaction allocates its sequence and saves the operation and any associated upload bytes. The UI overlays pending operations on the last compared server tree. Local storage also has [how the app was left](#how-the-app-was-left), and the heights of drawn blocks, under a short hash of each and without its text.

This is **not encrypted storage**. Anyone with the profile may read it. Eviction, clearing site data or closing before a local write completes can lose unsent work. The service worker does not upload drafts after all tabs close. A server backup cannot include changes that exist only in a browser.

To remove local vault data, finish work in every tab and sign out from the sidebar while connected. Sign-out syncs first. While anything has not reached the server, it stops with a message and you stay signed in. Revocation cannot erase another profile's cache. See [security](security.md).

## Save and sync timing

| Trigger | What the client does |
| --- | --- |
| Typing | Shows **Saving locally**. Targets a local save after 140 ms idle or 850 ms of continuous editing. Each save contains the full note snapshot, not a keystroke log, and takes the place of the one before it until that is sent. |
| Canvas | Targets a local save of the whole [canvas](../docs/write/canvases.md) after 300 ms idle or 5 seconds of continuous work. Sends it once a minute, or together with other changes, because every version that is sent stays in the history. Closing the canvas, Ctrl/⌘ S and the sidebar status send it at once. |
| Text or code file | The [page of the file](../docs/write/text-files.md) is saved and sent like a canvas. A change in a table is saved at once and sent with the next exchange. |
| Switching notes, hiding or leaving the page | Saves before switching; attempts a local flush on hide or `pagehide`. A browser unload warning is not a save guarantee. |
| Queued changes | Targets sync after 1 second idle or 5 seconds during ongoing work. Timers are scheduling targets, not network deadlines; sleeping or throttled tabs can be late. |
| Launch, focus, becoming visible, reconnect, sidebar status or Ctrl/⌘ S | Flushes local text and attempts an exchange. |
| Server event | An event schedules a comparison after about 120 ms. So does a broken stream, unless a retry is already planned. The browser connects again by itself. When the server refused the connection, the next successful exchange opens a new stream. Events are hints, not receipts. The stream sends an initial event and 20-second keepalive comments. |
| Failure | Each request may take 120 seconds, plus the time its bytes need at 32 KiB per second. The exchange as a whole has no limit. While active and browser-reported online, retries back off from 1 second, doubling to a 60-second base with ±25% jitter. Authentication or local storage errors need attention instead. |

One exchange runs at a time per client; another request during it asks for a further pass. Local saves do not wait for network I/O. On a trusted device, missing files download beside the exchanges in one tab at a time, so a large file does not hold up an edit. The status in that tab stays **Syncing** until they are here. When the server can't give one of them, the others still come, and a failed download retries with the same growing delays, or at once when the owner syncs. Where available, Web Locks coordinate uploaders and BroadcastChannel tells trusted tabs to reload shared state. Correctness also relies on operation IDs and transactional cursor checks, not just a tab lock.

A tab in the background can keep such a lock without ever finishing: the browser freezes it, or lets its scripts run but holds back IndexedDB, as Safari on iOS does after some seconds. So a tab first reads from IndexedDB and then asks for the lock. While it waits, it asks the tab at work every 5 seconds for a sign of life, which that one gives only after another read. After 5 seconds of silence the waiting tab takes the lock ([inTurn.ts](../web/src/sync/inTurn.ts)). A long upload keeps its turn as long as its tab answers.

## Delivery and causality

Three numbers answer different questions: `deviceSequence` orders local queue entries, `revision` identifies a version of **one item**, and `cursor` orders changes **across the vault**. A path is not an ID. A move can produce several revisions, including implicit edits to other notes.

1. **Identify.** The client checks `/api/session` for the same owner, vault and device before sending work. With nothing to send, it already starts step 3 meanwhile, and uses the answer only if the check passes. The server binds operations to the authenticated session, not just a `deviceId` supplied in JSON. The client estimates the clock offset from server time and the request's local midpoint.
2. **Push in order.** A sync pass takes a snapshot of the queue. The browser sends up to 50 non-asset operations together, splitting large batches and stopping before each attachment. It uploads that attachment separately and checks its receipt **before** sending later references. Before each upload it does steps 3 and 4 for what the server has already confirmed, so a long upload that fails does not cause earlier work to be sent again. A local preview URL is not an upload. A new version of an existing attachment is an operation of its own with its own bytes. While it waits and no attempt was made to send it, the next version takes its place. After an attempt it stays as it is, because the server may have it. Notes don't wait for it, since the file they show is already there. Edits of a note work the same way: a new one takes the place of the last one, together with what that one built on, if it was never sent and nothing else in the queue builds on it. Hours of writing without a connection become one revision. Just before a request, `claim` marks its edits as sent in a transaction of its own, so that even after a crash an edit that the server may have keeps its ID and content. What only the device knows about edits is under `edits` in the `private` store, not in the operations: an edit that is not listed there, such as one of an older version of the app, counts as sent. The entry also remembers the last replaced edits and file versions, in case another tab still builds on one: an edit or version then builds on what came before both, and a comment goes to the text that is there now. Each operation has its own `opId`; one HTTP request is **not** one all-or-nothing transaction. A failure can leave an accepted prefix. Retrying the same operation returns its original receipt unless the item was permanently deleted; reuse with a different request is rejected.
3. **Pull the complete tail.** The browser checks receipt IDs and order. It does not jump to the POST cursor, which could skip unrelated work. It reads `/api/changes` from the last compared cursor until an empty page, even after a short page. First use, a reset cursor (HTTP 410), a gap at the start of a page, a non-advancing page or cached entries without an edit date triggers a fresh `/api/tree` comparison. See the [HTTP API](api.md).
4. **Accept locally.** The client fetches affected note bodies and threads for cached or pending notes, or all changed live notes after offline opt-in. It commits the compared catalog, cursor, documents and removal of just the acknowledged queue entries together, provided another tab has not advanced the starting cursor. It releases unpinned upload bytes with that commit. Attachments refresh separately, checking the response ETag against the expected hash. A failed download can therefore follow a successful upload.

**Needs recovery** means the server rejected one or more operations. After a 400, 404, 409, 413 or 422, Folio validates any returned prefix receipts and retries remaining operations individually with the original IDs. It holds later changes to failed items, related paths and references to failed uploads. Independent operations can still sync. Lost connections, authentication failures, server faults (`5xx`) and incomplete receipts stop the pass. The changes stay pending and Folio sends them again.

Rejected drafts stay in the outbox, including when another device has permanently deleted the original. An attachment whose bytes this device has lost counts as rejected too, so that other work still goes out. Confirmed purges stop retrying. For a purged note with queued text edits, choose **Save as new note** in the alert to preserve the drafts under a fresh ID with a recovered filename. Folio changes the queued IDs together and keeps the sequence of edits and replies, without what moved, trashed or restored the old note. If a purged item was only moved or trashed here, these operations leave the queue by themselves. One that restores it stays, because this device can have the last copy. Other failures retry on later syncs. Use **Export pending work** to keep a copy, including operations that cannot be converted into a note. Check the export before clearing a device.

The first edit of a known note carries `baseRevision` and base text. Continued typing against a queued snapshot uses `parentOpId`. The server finds that parent's **submitted** text and path for the same device and item, not just the canonical version it returned. It rejects a missing parent rather than inventing one. A child written before a receipt did not see any competing rename, deletion or merged text in that receipt.

Acknowledging edit 184 cannot remove queued edit 185. If the user is still typing when a merged head arrives, the browser can map disjoint, not-yet-queued changes onto it. On overlap it keeps the submitted parent for server arbitration. CodeMirror applies incoming differences as remote changes, mapping the current selection and undo history without adding a local undo step.

## How the server combines notes

A submission matching its base adds no text change. If the base equals the current text, the successor applies even if its clock moved backward. Otherwise Folio compares **base → current** and **base → incoming**. It does not pick the whole file with the newest save time.

- The diff works on exact source bytes, lines first and then finer tokens. Separate edits within a line can both survive. Numbers stay whole; interior corrections to a plain alphabetic word can separate. Recognized fenced blocks, math, inline code, wiki targets and link destinations are treated as units. Two edits inside one fence may therefore compete even on different lines. Very large rewrites can produce coarse changes. This is a text merge, not proof that the resulting Markdown means what either writer intended.
- Identical replacements count once. Two different insertions at the same boundary compete. An insertion at either edge of a replacement is independent; an insertion inside it conflicts. Within overlapping groups the newest changes are considered first, keeping each change that does not overlap an already selected one. No conflict markers are inserted and review is optional.
- **Range provenance:** the server stores original edit stamps on spans, including zero-width marks for deletions. For a shared base it keeps competing changes, including suppressed ones: if a third change beats a broad replacement, an earlier, now-independent edit can survive again. Independent successors can be mapped back to that base. When the base changes, the server projects the winning spans and attributes changed runs using their contributing stamps, falling back to the content stamp if no span matches. A later edit elsewhere does not simply re-date the whole note. Only the last revision of an entry keeps this state, because it describes every edit since the note was new and grows with each one; earlier revisions keep their content and stamps.
- **Clock order:** the browser records the edit time and last known offset. The server applies offsets within ±24 hours. It marks larger offsets as estimates and ignores the offset. Missing times and times over one minute ahead of receipt use receipt time and are marked estimated. External and Git changes are estimates too. For concurrent ranges, later normalized time wins, then lexicographically greater device ID, then greater sequence. Disconnected clocks cannot establish exact physical order.
- **Missing base:** a supplied browser base must match a known hash when one exists. Without a trusted base for a note edit, Folio retains whole versions, compares the incoming and current content stamps and records **missing trusted base: compared whole versions by edit time**. It does not negotiate a replacement base with the browser. The same happens when the base is a known revision whose recovery object is gone: an error would make the device send the edit again forever, and hold up every change after it. Any other failure to read that object is a storage failure.

### Example: the late upload is not the latest edit

Both devices start with `Threshold is 60%.` and `Mode is draft.` on separate lines. Assume synchronized clocks.

| Time | Change |
| --- | --- |
| 09:00 | Offline laptop changes `60%` to `70%`. |
| 10:00 | Desktop changes `60%` to `75%`. |
| 11:00 | Laptop changes only `draft` to `ready`. Its snapshot still says `70%`. |
| 15:00 | Laptop reconnects and sends both snapshots in order. |

The shared result is:

```markdown
Threshold is 75%.
Mode is ready.
```

The laptop's second edit is relative to its own `70%` submission. It did not re-edit the threshold at 11:00. The desktop wins that range and the laptop wins the other. Look for `70%` in an earlier revision or a merge alternative, even if no Git checkpoint ever contained it.

## How the server combines canvases

An `.excalidraw` file is a list of shapes, and each shape has an ID and a version. When two devices changed the same canvas, the server compares both files with the version they started from, shape by shape:

- A shape that only one device added, changed or deleted is taken from there. This needs no review.
- If both changed a shape, the later edit wins as a whole. A change wins over a deletion. The result is marked as an automatic merge, and the history keeps the other version.
- The order from back to front follows the `index` of the shapes. Pictures on the canvas are kept from both sides.

If the starting version is unknown, or a file is not a valid canvas, the versions compete as a whole like those of other attachments. A canvas that is open shows what another device sent as soon as nothing in it is unsaved.

## How the server combines text files

A [file with text](../internal/vault/text.go), such as CSV, YAML or code, is merged like [the text of a note](#how-the-server-combines-notes). All three versions have to be UTF-8 without null characters and at most 4 MiB. Otherwise they compete as a whole.

The merge knows nothing about the format. Two devices that change different cells of a CSV file keep both changes. If one adds a column and the other a row, that row is shorter than the others. The table shows its missing cells as empty.

## Names, deletion, attachments and comments

| Concurrent work | Server behavior |
| --- | --- |
| Rename, move and edit | Basename, parent ID, live/deleted state and content are tracked separately. Renaming `Draft.md` to `Plan.md` and moving it to `Work/` can yield `Work/Plan.md` with the content edits intact. A field unchanged since the base or parent can advance directly; later same-device sequence also counts for field updates. Competing changes otherwise use edit stamps. |
| Folder moves create a cycle | The server cuts the oldest parent assignment in the cycle, breaking an exact tie by item ID, and moves that item to the root. Missing destination folders can be created; historical paths help resolve moved destinations. A change with a strict revision check, as the [MCP](mcp.md) tools and scheduled tasks send, names the folders as they are now: a folder that had the name before is not its destination. |
| Two IDs claim one path | The earlier name/parent claim keeps the spelling, with ID as a final tie-breaker. Other items get a deterministic ID-derived suffix before the extension, such as `Plan-a1b2c3d.md`. This differs from the browser's `Plan (2).md` for a known upload collision. Restoring a deleted file to an occupied path makes a new claim. |
| Edit versus trash | A later deletion leaves a recoverable tombstone; a later edit can revive the item and required parents. A later child edit can survive a folder deletion while older siblings remain trashed. Restoring a folder revives descendants sharing that deletion stamp, not independently deleted items. |
| Attachments | Identical browser uploads at the same path can share one ID by size and SHA-256, with a device-specific alias for queued dependent operations. Different bytes under competing IDs get distinct names. Replacements of one asset ID compete as whole blobs, not a text diff. Only [canvases](#how-the-server-combines-canvases) and [text files](#how-the-server-combines-text-files) are merged. |
| Passage comments | Replies are combined by message ID and ordered by time then ID. A newer reply can reopen an older resolution. Quotes use UTF-16 offsets in the exact source, including CRLF. The server remaps exact quotes using changes and surrounding context; open discussions with uncertain or missing matches become detached. When the server itself corrects a link inside a passage, because a file or the note moved, the discussion stays there and its quote gets the new link. Resolving a detached discussion preserves its last quote. If the quote is still missing when reopened, the discussion returns to the detached list. |

Moves and their related link rewrites publish together. The server uses parsed targets and prior resolution to update inbound links, embeds, quoted YAML link values, the paths in `<img src>` and `<a href>`, and relative links inside moved notes. Paths in HTML tags are not listed as backlinks. It qualifies short links if a new basename would change their destination. For offline text it reconstructs earlier paths and accounts for the uploading device's renamed attachments before merging. When another file has an earlier path by now, a link there means that file if the same device put it there, or if the change comes from an agent. The server can't tell what another device has seen, and takes the earlier file then. Ambiguous or unresolved links are not guessed. When a file moved outside Folio, the links stay as they are in a note that the server can't read at that time, and in one that the new links would make longer than 4 MiB. Check references after path collisions or external reorganizations.

### Names and texts in another Unicode form

A file from a Mac can have `ü` as a `u` with a combining mark (NFD), while the note that links to it, or what somebody types, has one letter (NFC). Both forms look the same, so Folio compares their NFC form where it looks something up. Looking something up never changes a note, and the server and the browser have to give the same answer.

- **Links:** a link, an embed or a path in an HTML tag that finds no file by its exact name is looked up once more by the NFC form of all names. So an exact match always wins, also over a closer file in another form, and files that differ only in form are as ambiguous as files of one name. When the file moves, the parts of the link that stay the same keep the form they have, unless it would lead to another file. [links.go](../internal/links/links.go) and [links.ts](../web/src/vault/links.ts) do this, and [links.cases.json](../web/src/sync/links.cases.json) tests both.
- **Search:** the words, the names and the texts are all compared in NFC. The place of a hit and the text around it are those of the note as it is written: in a note that is not in NFC, `links.Written` and `written` find the place again, and take a letter together with its marks. [search.go](../internal/vault/search.go) and [wordSearch.ts](../web/src/sync/wordSearch.ts) do this, and [wordSearch.cases.json](../web/src/sync/wordSearch.cases.json) tests both.
- **Tools for AI:** paths and quotes [follow the rule of links](tools.md#paths-and-quotes).
- **Tags:** two tags that differ only in their form or in capitals are one tag, as `links.Fold` and `folded` compare them. The notes keep their spellings. [noteIndex.cases.json](../web/src/sync/noteIndex.cases.json) tests the server and the browser.
- **Folders and pages that a property or a setting names:** the folder of a template is compared like a tag. The page or folder of a scheduled task and the folder of a view follow the rule of links, with `At` on the server and `entryAt` in the browser.
- **New names:** the app and the tools for AI take a name for taken if another file has it in any form, and put a new file into the folder that is there. The vault itself allows both where the file system does, because such files can come from outside of Folio.

## Sizes of blocks

How large a picture, a table or another block is shown is not in the Markdown, so it has no revisions and no history. Each size has an ID and a place in its note: the offsets, and a mark that finds the block again in another text. The mark is the name of the file that the block shows, or else what it starts with, and how many blocks above it have the same. The browser ([blockMarks.ts](../web/src/editor/parts/blockMarks.ts)) and the server ([marks.go](../internal/links/marks.go)) have to mark a block in the same way, and [blockMarks.cases.json](../web/src/editor/parts/blockMarks.cases.json) tests both.

- **Exchange:** after the notes in the same pass, so that a block is there before its size. It first [asks for what is new](api.md#sizes-of-blocks) and then sends what was chosen, moved or taken away here. Trouble with it never holds up the notes: the next pass tries again.
- **Two devices choose a size for one block:** the one that arrives last counts. A device that only follows a block to its new place never brings back an older size.
- **The first time on a device, or after the server got a backup back:** for a block that has a size on the server, that one counts. The server gets the others.
- **A block that isn't in the text yet:** its size waits for it, and doesn't go to another block.
- **A file gets another name:** when the server [corrects the links](#names-deletion-attachments-and-comments) to it, it changes the places of the sizes in the same transaction ([sizes.go](../internal/vault/sizes.go)), and the devices get them as news. So it doesn't matter who renamed the file, or whether a device has the note open. This also holds for a table or an HTML tag that begins with such a link, for a note that comes back from the trash, and when another program changed the name and the links together.
- **A size from a device that didn't know the new name yet:** if the note doesn't show the file of the size, the server looks for one there that had this name before. The device gets the place back with the new name.
- **Storage:** the local storage of a trusted browser, one item per note, up to 300 sizes each. Without **Keep me signed in** they are only in memory. Signing out removes them. So does the permanent deletion of the note.

## Collapsed sections

What is collapsed is not in the Markdown, so it has no revisions and no history. Each section has a key: a hash of its heading, of the title of a collapsible block or of the first lines of long code, with a number when the same is there again. Only the sections that show other than their Markdown says are kept. The browser ([sections.ts](../web/src/editor/folding/sections.ts)) and the server ([sections.go](../internal/links/sections.go)) have to find the same sections with the same keys, and [sections.cases.json](../web/src/editor/folding/sections.cases.json) tests both. The server leaves out long code, because no tool changes it.

- **Exchange:** after the notes and [the sizes](#sizes-of-blocks) in the same pass, in the same way. A device keeps what it shows, and what the server has as far as it knows. The difference is what it still has to send.
- **Two devices change the same section:** the change that arrives last counts. What was changed on this device and is not sent yet stays when news comes for the same section.
- **The first time on a device, or after the server got a backup back:** what is on the device and on the server comes together.
- **A heading gets another name:** the editor that shows the note sends the old key and the new one. In a note that another program changed, the section is open again.
- **A key that the text doesn't have:** it stays, because the text of another device can come later. While text above turns the headings into something else for a moment, such as a formula without its end, they keep their state too.
- **The open note** follows changes from other devices, tabs and the assistant at once. A section around the caret stays open while the owner writes there.
- **Storage:** the local storage of a trusted browser, one item per note, up to 500 sections each. Otherwise as for the sizes.

## How the app was left

The app looks the same on the next device: open folders, panels with their sizes, Files or Chats, the sorting, the last note, how far each note and PDF was read, on which side the chat of a note is, which notes were opened from a chat, closed groups of views, pinned tools, own colors, [hidden](../web/src/sync/hidden.ts) and [pinned](../web/src/sync/pins.ts) files, and the settings. Each of them has a key: a name, and for what belongs to a file, a folder or a chat also its ID, such as `sidebar` or `scroll:<ID>`. [appState.ts](../web/src/sync/appState.ts) keeps a value under it, and doesn't know what it means. Whoever reads one checks its shape, because it can come from another version of the app.

- **Exchange:** not in a pass, but by itself. A click reaches the server half a second later, and at once when the page is hidden, because the owner can be on the way to another device. The other devices hear of it and [ask for what is new](api.md#how-the-app-was-left). A pass does the rest, for example after trouble or a time without a connection. A page that comes back to the screen always asks.
- **Two devices choose something else:** the latest choice counts, also when it arrives first. A phone can send hours later what it had when it was put away.
- **The start of the app:** before it draws anything, it asks for what is new and waits up to 2.5 seconds. So nothing moves after it is there. Without a connection, it starts with what the device has.
- **Another device and another tab:** a page follows other devices at once. Two tabs of one browser keep their own folders and panels, and share only the settings and which files are hidden or pinned. A new tab opens with what was chosen last.
- **The place in a note or PDF** moves by itself only while the owner is somewhere else: the page is hidden, they did nothing since it came back, or for a minute ([ownerActs.ts](../web/src/lib/ownerActs.ts)). Such a move is not kept as a choice of theirs. The open note never changes to another one.
- **The first time on a device, or after the server got a backup back:** what the server has counts, and it gets the rest.
- **A device of its own:** with **Sync view and settings** off, it neither sends nor asks. When it is on again, the device starts like a new one: what the server has counts, and it gets the rest. The switch is only on the device, and signing out turns it on.
- **What stays on the device:** the sign-in, notifications, messages that are not sent, the heights of drawn blocks, which panel is open at the right, and which chat stays there while the notes change. That the chat of a note has its place at the right syncs, so the note opens with it.
- **Storage:** the local storage of a trusted browser, one item for each key. Without **Keep me signed in** it is only in memory. Signing out removes it here, and the permanent deletion of a file what belongs to it. A value over 64 KiB stays on the device.

## Trash and daily cleanup

Trash is recoverable for **30 days from the time the server accepts the deletion**, even for an offline edit. The links of a note in the trash stay as they are when files move, and catch up when it is restored or changed. **Clear trash** permanently deletes everything currently in the server's trash, including version history, comments and private page chats. It does not remove live files, even if a deleted page was their only reference.

The server runs cleanup daily at midnight UTC and catches up after downtime. It permanently deletes expired trash and moves unreferenced attachments, including generated images, to the trash, as one change with the source `cleanup`. It does not touch live notes or folders. A newly uploaded or replaced file has an hour's grace to let the referencing edit arrive, and one that came back from the trash has 30 days. While the server can't read some file or folder of the vault, it keeps all attachments, because that one may refer to them.

References in current notes, **including notes still in the trash**, comments and page chats count, with the questions that wait for their answer. So do pictures that the assistant [made in a chat](ai-protocol.md#pictures-in-a-chat), files that it [saved from the web](ai-protocol.md#files-from-the-web) or a server, files with the passages that a question is about, custom page icons and [the owner's icons](tools.md#icons), wiki links, Markdown, HTML and plain filename mentions. An attachment that is in use protects the files that it names: a page, a canvas, and every text file that Folio shows, such as LaTeX, reStructuredText and code ([named.go](../internal/vault/named.go)). In `.tex` and `.rst` a name counts without its ending too, anywhere in the text, because of `\includegraphics{plot}`, `\input{chapter}` and `plot.*`. So a figure called `results.png` also stays when a paper only has the word "results" in it. Of LaTeX and code, the first 64 MiB are searched. Ambiguous or former filenames can keep more than one file. Version history and unsent edits on another device don't keep an attachment out of the trash.

Nobody decided to delete an unreferenced file, so its head has `Unused` set and [unused.go](../internal/vault/unused.go) treats it differently from what someone moved to the trash:

- **It comes back with a mention.** Every accepted change of a note, its comments or an attachment that can name others takes the files out of the trash that it mentions, in the same batch. When a live file or another unused one has the same name, only the file that the link resolves to comes back. A markup attachment over 4 MiB is only searched for names, so it brings back the files whose name no other file has. The server can't follow the paths in LaTeX and code: there, the file that shares the most folders with the text comes back, and several if they share as many. Any change of the file itself brings it back too, even one with an earlier edit time. When the cleanup finds a file there that is in use, because it is the original of an edited picture or because LaTeX or code names it, it brings that back too. The edit of a client that is restricted to a folder doesn't reach files outside.
- **It waits for earlier versions.** When its 30 days are over, the server looks through all revisions of notes and of attachments that can name others. If one still mentions the file, it stays for another 30 days. The server reads old versions, and the current text files, without blocking edits. Only what changes meanwhile is read again while it does.
- **Restoring a version** resolves its links with the paths of that time. Links to files that moved since then change along, and unused files come back.

The icon of a page that was permanently deleted is deleted without going to the trash. **Clear trash** also deletes unused files that an earlier version mentions.

Permanent deletion invalidates older sync cursors. The next pull refreshes the tree; an old operation cannot recreate a purged ID. Export any pending work on a purged page and save it as a new page. This is not secure erasure: older Git commits, backups and disconnected browsers may still have copies.

## Filesystem edits and crash recovery

Run **one writer**. A second process on the same volume waits up to 10 seconds for the first one to stop, then exits with an error. A network file system without file locks can't give this protection. The server hashes the whole vault on startup. After that it scans when the filesystem reports a change, coalesced for about 160 ms, and every 45 seconds in case it didn't. A scan reads only the files whose identity, size, modification time or change time (`ctime`) differ from the last one. Programs can preserve the first three, but not the change time. A file that changed just before it was read is read again, because the next change could get the same time. For filesystems that report less, the [daily cleanup](#trash-and-daily-cleanup) starts with hashing all files again, without blocking edits. Before editing a live note the server checks its disk hash; structural operations also inventory the tree. A detected pre-write change triggers reconciliation and one retry.

Same-path, same-kind replacements keep identity. A missing file and a new file of the same kind can match by an identical hash. When several have the same content, such as empty notes, their filesystem identity decides, as it does for live directory renames. Moving and changing bytes at once, copies that nothing tells apart or moves across scans can instead produce new IDs and old tombstones. External changes use observation time, not filesystem modification time. Hidden paths, symlinks, special files, unreadable files and invalid Markdown are not imported as normal entries. Notes must be UTF-8 without NUL and at most 4 MiB. A known file that becomes unreadable or invalid, for example because another program has written only half of it, keeps its ID and last version. The server doesn't write to it meanwhile and rejects changes of it with the reason, which the browser shows. Once the file is valid again, its content is imported as an external edit and the waiting changes are merged. A file that another program writes, moves or removes while a scan reads it is left for the next scan: a known file keeps its last version until then, and a new one only holds its name. The other files are taken over, and neither an edit nor the start of the server fails. What gets another name while the folders are read can be listed under both names, under none, or under one that is gone when the scan comes to it. So when a folder got or lost a name during a scan, which its times tell, or something was gone, the server reads the folders again before it takes anything over, at most three times in all. Otherwise the file would become a second entry, or its entry would go to the trash with its history and comments. A folder that goes to the trash or gets another name stays on disk when it holds files that the server doesn't track, because it never removes those. The server remembers such a folder (`vault_leftovers`) and keeps it out of the vault, where a scan would take it for a new folder. With a file of the vault in it, it is a folder again. A folder that is created or restored at its path uses it, a file gets another name, and once it is empty the next scan removes it. The portable manifest and thread files bootstrap an empty store; they are not a live metadata editing interface.

An uncoordinated editor can still race the final write, and scans can miss intermediate versions. Prefer [MCP with revision checks](mcp.md) for live automation. Stop the writer and take a full backup before bulk filesystem changes.

For each accepted mutation, including implicit rewrites, the server:

1. Saves immutable content by SHA-256 in `recovery/blobs/` and records a roll-forward batch in `state/app.sqlite` with expected before/after disk states. Before that it makes sure that it may write in every folder that the change touches. It rejects the change otherwise, because nothing else can be saved, and the server doesn't start, until the journal is finished. Links in a note that it can only read don't follow a file that moved outside Folio, and the cleanup leaves files that it can't remove.
2. Applies file changes using synced temporary files and atomic installation, syncing directories where supported. It writes the portable manifest and affected thread files under `vault/.workspace/`.
3. Commits revisions, path changes and the operation receipt and removes the journal entry in one SQLite transaction. The explicit receipt comes after implicit changes. Only then are the new heads published and subscribers notified.

The filesystem and SQLite are not one transaction. A filesystem reader can see a partially applied multi-file change. After interruption, startup finishes the journal before inventory; pending work is also retried before further writes. Replay skips completed disk changes and avoids blindly replacing unexpected content, which can be picked up by reconciliation. If recovery fails, preserve the whole volume, check space and ownership, and restart a single writer. Do not delete journals or blobs. See [full backup and restore](../docs/maintain/back-up.md).

## Recover your work

- **Offline · N pending / Sign in to sync:** keep the tab open. Reconnect, click the status or **Sign in**, and use the original profile, device and vault. **Keep working offline** dismisses the in-app prompt. If identity changed or access cannot be restored, export before switching. Do not clear cookies or site data as a first troubleshooting step.
- **Storage full / Not saved / repeated Sync failed:** use **Export pending work** in the alert before leaving. The download contains the unsaved Markdown or a JSON export with pending operations, attachment bytes and a canvas that is not saved yet. If the browser has lost the bytes of an attachment, the export has its path under `missing` and everything else as usual. A canvas that is larger than the upload limit is in it only while its note is open: once another note takes its place, nothing can make the canvas smaller, so its unsaved changes are given up and other files can be saved again. Protect it like the notes themselves. If export fails, use **Note actions → Download Markdown** and keep original attachments. Fix quota, access, size or server errors and click the sidebar status to retry. When only the offline copy has no room or misses a file, everything the owner wrote is safe and the exchanges go on as usual, so the alert offers no export.
- **Unexpected merged text:** choose **Review automatic merge**, or **Note actions → Version history** online. Compare revisions and **Review automatic merge · alternative** when present. Copy a missing phrase back rather than replacing unrelated edits.
- **Wrong version or attachment:** save a copy of current work first. Selecting a version previews it without writing. **Compare** shows changes against your draft. **Restore** starts a branch from the selected content while retaining the other edits. Paths and comments stay current. Consecutive browser saves less than ten minutes apart appear together. Expand a group to see each saved revision. This grouping leaves sync timing and recovery copies unchanged. Restoring a note alternative edits the open note. The history of an attachment shows and restores each revision, and compares text. It has no side-by-side view of pictures or canvases, and offers the losing version of a merge only for text. Wait for **Synced** and inspect the result.
- **Deleted item:** open **Trash → Restore** or use **Restore from trash** on the unavailable item. Check its resulting path and any separately trashed children. Use history for earlier content.

Server history follows item IDs across moves and is retained until the item is permanently deleted. Budget disk space for revisions, rejected contenders and blobs in addition to Git. For disk loss or migration, use [Git and disaster recovery](git.md), not the browser cache or a live copy of SQLite.
