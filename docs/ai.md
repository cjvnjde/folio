# Folio assistant

**One chat, one send action.** Ask a question for a streamed answer or describe a change to have Folio apply it. This is intentional. There is no mode switch or approval queue. Inline comments are instructions for the assistant too. When AI is enabled and available, posting a comment saves the message and starts a run.

The assistant can search the whole vault, read notes and supported files, open public pages and use a configured search service. A mention helps it find the right file. The browser applies validated changes through the ordinary editor and sync paths. The AI service has read-only access to vault storage and cannot run commands or invoke MCP.

## Using the assistant

- Click the bottom input or press Ctrl/⌘ J. Try “Which assumptions does this outline leave unexplained?” or “Shorten this paragraph without changing its links.” Enter sends; Shift+Enter inserts a newline.
- The current page is available automatically. Select a passage and choose **Chat** or type `@selection` in chat and choose **Selection**. Repeat to reference different passages in the same prompt. You can also use `/selection`. Click **+** to browse commands with your draft visible, or type `/` to search in the prompt. Type `/mod`, press Enter, filter the available models and press Enter again. `/effort` changes the thinking level when supported. Escape restores your draft and keeps focus in the prompt. Click back in the note to minimize floating chat.
- Choose **Settings → AI** to configure models for this workspace or disable AI on this device. With AI off, you can still attach images and save comments without sending them to the provider.
- Use `@` or **From vault** to point to a specific file. Hover over a note mention to preview it. Inline code, indented code and fenced examples keep literal mentions. Drop files on chat or choose **From device** to upload them.
- Folio sends file metadata and a Markdown link first. The model can request supported content when needed. Removing a mention removes that prompt reference. It does not restrict vault access. Archives and unsupported formats supply metadata only.
- Try “Create a summary of this page in Projects/Brief.md”, “Update the deadline in both launch notes”, or “Move the meeting notes to Archive and rename January.md to Kickoff.md”. The model is instructed to organize files only when you ask. Asking for a plan gives it a reason to respond with suggestions.
- Ask for [tags](guide.md#tags) and [templates](guide.md#templates) in your own words: “Which notes are tagged #trip?”, “Tag this page”, “Make a template for meeting notes and use it for every new note in Work” or “Create a page for our weekend in Porto from the trip template”. The assistant prefers the tags you already use. A note it creates starts from the template you name, or from the one set for its folder. It fills in the blanks it knows from you and leaves the others for you. Click a tag in a reply to see its notes.
- Ask for a [canvas](guide.md#canvases), such as “Draw our weekend in Porto on a canvas”, or for a change to one: “Make the server box green and connect it with the backup”. See [what it can do there](#canvases).
- Activity text shows searches, reads and checks. Only a completed tool result can make an edit. A normal reply stays in chat until you ask for a note.
- Ask “Attach this screenshot below the introduction” for an inline picture, or ask for a download link. The model can insert either without reading the image. Image previews in the composer and chat history come from the vault.
- Try “Add a download link for this file under Reference files.” The editor applies the link as an undoable change. Uploading alone leaves a file unreferenced and subject to daily cleanup.
- Ask page chat to create [linked HTML widgets](guide.md#live-tables-and-linked-widgets). Try “Add a status filter and a list below my task table. Have the list follow edits to the table.” Save the widgets in the note to connect them to its data.
- Use the chat icon beside the conversation title to choose an emoji or image. Chat icons are private to this browser and persist on trusted devices. Ask for an [interactive HTML embed](guide.md#interactive-html) to get a self-contained widget in a note or reply.
- Use `/new` to start fresh without deleting earlier conversations. Open the chat title menu to restore one. An unsent prompt stays in the input when you change chats. Move chat to the right panel to keep writing alongside the conversation. Closing it returns to the small composer.
- Select a passage, including code, and choose **Comment** to start a separate conversation. Comments and replies automatically request AI when available. Page chat doesn't inherit these messages. The model can request discussions on this page with its comment tools; paste a comment link into chat to point it at a particular thread.
- Offline or without a provider, comments can still be saved. Sending to AI requires a live session, connectivity and a configured provider. Inline user messages are saved before requesting AI, so they can remain even if generation fails.

### Review, apply and undo

The browser checks returned ranges against the submitted Markdown and requested scope, then maps them onto the live text. Inline edits require a matching passage. If an edit can no longer be applied safely, check the current selection and ask again. Use Undo in the editor or [version history](guide.md#compare-and-recover-versions) to recover earlier text.

For changes across notes, the browser checks identities, revisions and excerpts first. It applies the current edit, other note edits, then file operations. File operations use normal sync and can finish separately. Check each affected note if a run stops partway through. Undo for another note is available while its editor state remains in the recent-note cache (six notes up to 512,000 editor characters each). History is available after sync. Use a move or rename to reverse a file operation.

Chat records the browser outcome. A pending proposal appears as unconfirmed, a stale edit as skipped, and a partially applied plan as partial. Applied means the browser made the change. Check **Synced** separately for server persistence.

## Configure an OpenAI-compatible provider

Set these on the **server** process, then restart it or recreate the container. Example with a deliberately non-routable API root and a file mounted read-only inside the container:

```dotenv
AI_BASE_URL=https://provider.invalid/v1
AI_API_KEY_FILE=/run/secrets/folio_ai_key
AI_MAX_CALLS=32
AI_MAX_OUTPUT_BYTES=65536
```

Use the provider's API root, not a completions URL. Folio appends `/models`, `/chat/completions`, `/images/generations`, `/images/edits` or, for [edits on OpenRouter](#generate-one-image), `/images`. Use HTTPS outside loopback. Omit credentials, query and fragment. Folio sends the key as a Bearer token and does not follow redirects. A nonempty `AI_API_KEY_FILE` takes precedence over `AI_API_KEY` even when unreadable or empty. Mount the file where the server can read it.

**After setup or upgrade**, configure models in Folio, not in environment variables:

1. Open **Settings → AI → Manage models**. Search the provider's catalog and enable **Chat** or **Image** for each model you want. The key stays on the server.
2. For each chat model, select its permitted thinking levels. If your provider returns only model IDs, choose capabilities and levels supported by that model manually. Leave the levels empty for models without a thinking control.
3. Choose the default chat model, thinking level and image model, then **Save models**. Leave either model list empty to disable that feature. Without a thinking override or a configured default, the provider decides.

These choices are saved in the workspace database for the configured provider URL. The session returns the endpoint host and enabled choices, not a live capability check. The Models list marks the default chat and image models and shows every enabled thinking level. A checkmark identifies the default level. Trusted browsers cache the provider catalog for this workspace. **Refresh models** fetches a new list and keeps compatible unsaved choices. Saving always checks the live provider catalog.

| Setting | Default | Allowed | Meaning |
| --- | ---: | ---: | --- |
| `AI_MAX_CALLS` | 32 | 1–128 | Maximum provider calls per run, including tool follow-ups; not a rate limit |
| `AI_MAX_OUTPUT_BYTES` | 65,536 | 1–262,144 | Generated content **per call**, including the entire edit JSON |

Unset or empty budgets use defaults. Invalid or out-of-range values disable AI rather than being clamped. These are byte and call limits, not token or spending guarantees. Folio does not send a provider token cap.

### Web access

With chat configured, ask “Open this link and summarize it” or “Check the current release notes and cite the sources.” The assistant can fetch public HTTP and HTTPS pages on their standard ports. It extracts HTML or plain text without running scripts or using browser cookies. It checks each redirect and connects directly to public addresses. Pages requiring sign-in or JavaScript may be unavailable.

To enable **web search**, set one server variable and restart Folio.

| Variable | Service |
| --- | --- |
| `AI_SEARCH_API_KEY` | [Brave Search API](https://api-dashboard.search.brave.com/app/documentation/web-search/get-started) subscription token |
| `AI_SEARCH_URL` | Full [SearXNG search endpoint](https://docs.searxng.org/dev/search_api.html), for example `https://search.example.org/search`, with JSON enabled. Takes precedence over Brave. |

Only use a trusted search endpoint. Search terms go to that service. Requested sites see the URL and the server's network address. The model is instructed to use public search terms, treat web content as untrusted and cite links. Verify important claims against those sources. If neither variable is set, opening a URL still works.

## What leaves the note

[Image generation](#generate-one-image) sends only the image prompt and chosen image model. A generated page icon sends only its description, inside a fixed icon prompt. [Emoji suggestions](#suggest-emoji) send only the words typed in the icon search. [Image comments](#image-comments) send the selected image bytes, including any embedded metadata, and a list of the marks drawn on it to the chat model. For edits that repaint the picture, the image also goes to the image model. The following scope rules apply to chat and Markdown edits.

The browser sends the **full current Markdown snapshot** to Folio even for a selection, including unsynced text. Folio verifies its hash and selection and reads the live note's path, thread and any requested context from the vault. It does not require the snapshot to equal the stored revision. The provider receives the instruction, your local date and time, document path, scoped content and applicable discussion/context below, not the request's full transport envelope. A selection limits the editable range **on the current page**. The provider can also receive nearby text, previous exchanges, search hits, paths and content from elsewhere in the vault. Use a provider you trust with the workspace.

All text budgets below count UTF-8 bytes, not characters. KiB and MiB are binary units.

| Input | Behavior and limit |
| --- | --- |
| Request | 12 MiB JSON body; note text required, at most 4 MiB, no NUL; nonblank prompt with no separate length limit |
| Scope | The current page, a single passage with up to 512 bytes of context on either side, or up to 16 separate passages totaling 24 KiB. For multiple passages the model receives the quoted regions without the intervening text. The active color scheme informs HTML generation. |
| Comment tools | Page chat can list or read discussions on this note on demand. Each follow-up call counts toward `AI_MAX_CALLS` and the image/PDF budget. Inline chats do not have these tools. |
| Discussion | Most recent contiguous suffix of up to 12 messages and 8,192 bytes of message text. Page chat considers the last seven completed turns of this conversation on this note. Inline runs use the open thread, excluding a matching final user prompt already passed as the instruction. |
| Attachments | Up to six distinct referenced files or discovered assets. Separate note lookups share the tool history budget. Each shared text source gets `floor(12 KiB / (count(autoIds) + count(contextIds)))` per call for prompt attachments. Additional discovered text assets get 2 KiB each. Shared images and PDFs count in the divisor. Notes and supported text attachments are excerpted if necessary. |
| File metadata | Any live note or attachment. Uploads follow the vault limit (`UPLOAD_LIMIT_MIB`, default 64 MiB). Markdown uploads follow the 4 MiB note limit. |
| File contents | NUL-free UTF-8 text, data, SVG source, common source files, PDFs, PNG, JPEG, GIF or WebP up to 2 MiB each. Choose a provider and model that support these formats. Folio counts media on each provider call, up to 16 MiB per run. |
| Larger pictures | For PNG, JPEG, GIF and WebP over 2 MiB, Folio can send a JPEG preview of the first frame, up to 1,600 pixels on its longest side and turned upright. The original stays in the vault. Decoding is limited to 64 MiB of input, 32 megapixels and 32,768 pixels per side. |

### Long notes

Folio sends the entire page or selection when it fits in 24 KiB. For larger scopes, the model receives line and byte counts and can search and read the submitted snapshot. Name a heading, quote distinctive text or select a smaller passage to help it find the right section.

- `search_page` searches by literal `query` or per-line RE2 pattern (`regex: true`). Queries are 1–256 bytes. Optional `startLine` and `limit` (1–20) control paging.
- `read_page` takes `startLine`, optional inclusive `endLine` and optional `byteOffset` within the first line. Lines are one-based within the scope; byte offsets start at zero. Each read returns up to 8 KiB of editable text and a region ID. Use a returned `next` object as the next call's arguments.
- Up to 32 snapshot lookups share a 64 KiB tool-history budget with vault, web, attachment and comment lookups. A run allows at most 64 lookups overall. Each provider follow-up also counts against the call and media budgets. A final `apply_edits` can target multiple returned regions. Invalid or overlapping changes fail together.

Page prompts and final replies (including edit summaries, not the patch set) are stored in Folio's SQLite history on success. Inline messages instead belong to the note's threads and are saved by the client. Starting a new conversation retains earlier chats. Check your provider's retention policy before sending private material. See [security](security.md).

## Folio HTTP protocol

Use the authenticated [Folio API](api.md), not the provider key. Send the session cookie; POST and DELETE require `Origin` matching the configured Folio origin and `X-Folio: 1`. Use `Content-Type: application/json` for the POST. IDs match `[A-Za-z0-9_-]{1,128}`. Generate a fresh request ID per intentional run, e.g. a UUID.

### Block sizes

For visual changes the provider can call `apply_edits` with a unique excerpt inside each block, using [layout fields](api.md) in place of a text replacement. For example, a table request can use `{"regionId":"part-1","expected":"| City | Month |","layout":{"equalColumns":true,"heightScale":1.25}}`. Use a separate request for Markdown changes. The browser checks the snapshot and selection, resolves the blocks and applies the sizes in one undo step. Local presentation does not sync or change the Markdown.

### Image comments

Right-click a local PNG or JPEG and choose **Comment**, or use its comment icon. Markdown images, wiki embeds and HTML `<img>` tags share one input. When AI is available, sending a comment calls `POST /api/ai/image-comment`. This endpoint checks the attachment ID, content hash, format and size before sending the image, your message, the picture's size, any marks drawn on it and up to eight prior messages from this thread to the default chat model. A request to resize the display can use `resize_preview` without generating an image. The chat model needs vision and function tools. The request excludes the rest of the note and page chat.

A question gets a text reply. For simple marks on top of the picture, the chat model calls `draw_on_image` with up to 64 lines, arrows, rectangles, ellipses, pen or highlighter strokes and text labels. Points use a grid from 0 to 1000 on each axis, colors and sizes are named, and `remove` lists the IDs of earlier marks to delete or replace. The server validates the proposal and returns it as `{"draw":{"marks":[…],"remove":[…]}}` without writing anything. The browser draws the marks and saves a copy like **Draw on image** does, so you can change each one by hand. When no marks remain, it points the link back at the original. Drawing needs no image model and leaves the rest of the picture unchanged.

For a clear request that has to repaint the picture, the chat model can propose one `edit_image` instruction. The browser checks the anchor and file again before sending the instruction and the same image to the default image model through `POST /api/ai/images`. This adds a second provider call for edits. The browser saves the result as a new attachment and updates only the selected link in one undoable edit. The reply links both files. If you switch pages or the target changes, Folio skips the replacement. A provider error, invalid proposal or unchanged image leaves the original intact. Turn off AI on this device to save comments without sending images to a provider.

### Canvases

In chat and in comments, the assistant can do on a [canvas](guide.md#canvases) what you can: add boxes, ellipses, diamonds, text, arrows, lines, pen strokes and pictures from the vault, and move, resize, rotate, restyle, connect, group, reorder and remove what is there. In a comment it can only change a canvas in the passage, or make a new one.

`read_canvas` returns the shapes with their places, and `edit_canvas` adds, changes and removes some of them by ID. The server can't draw, so it sends each call to the browser as a `canvas` event with all changes of the run so far. The browser makes them on a copy and answers with the places of the shapes, what overlaps, and a PNG of up to 1,400 pixels in the colors you see. The model gets the picture too and can correct its work. Pictures count toward the media budget of the run, and only the newest one of each canvas is sent. If the model refuses pictures, Folio continues without them.

Nothing is saved while the run works. Its last event has one action for each changed canvas, `edit_canvas` or `create_canvas`, and the browser makes the changes on the current version of the file. Shapes that someone else changed meanwhile stay as they are. On a canvas that is open over the page, Undo takes a change back. For others, use the [version history](guide.md#compare-and-recover-versions) of the file.

The page has to stay open while the assistant works on a canvas. After 45 seconds without an answer, the model is told that the canvas could not be opened.

### Suggest emoji

`POST /api/ai/emoji` takes `{"query":"…"}`, nonblank, up to 200 characters and at most 4 KiB, and returns `{"emoji":["🧾","📊"]}`. The default chat model receives only a fixed instruction and the query, with the lowest thinking level it offers (none, minimal or low) because the answer is short. Folio keeps up to 24 tokens that contain a symbol and no letters; the browser shows only those it knows as emoji. An unknown field or invalid query returns 400, no chat model 503 and a provider failure 502. The request shares the active AI slots with chat and images.

### Generate one image

`POST /api/ai/images` takes a JSON body of at most 12 MiB:

```json
{"prompt":"A watercolor lighthouse at sunrise","model":"gpt-image-2.5-flare"}
```

The prompt must be nonblank and free of NUL characters. Omit `model` or send an empty string to use the workspace default. An unknown model or field returns 400 before contacting the provider. Without a source, the provider receives only the prompt and image model.

For an image edit, include `source` with the live attachment's `id` and `hash` from the file catalog. Folio reads the matching snapshot and checks the same PNG/JPEG size and pixel limits as for generated images. Missing or unsupported sources return 400 and a stale hash returns 409. The provider must accept multipart `POST /images/edits` with `model`, `prompt` and one `image` file, and return the same base64 format as generation. The upload uses a generic filename. If that path returns 404, as on OpenRouter, Folio sends the edit once more as JSON to `POST /images`, with the picture as a data URL in `input_references`. The note and thread history stay in Folio for this request.

Success is **200 with raw PNG or JPEG bytes** and the matching `Content-Type`, not JSON or a stream of events. Generation does not write a vault file or chat history. Save the result through the [normal attachment upload](api.md). Disconnecting cancels the request, but a provider may already have billed it. Apart from that second path for edits, there is no retry or request ID deduplication. Images share the four active slots with chat. Images, image comments and emoji suggestions may each take three minutes. An oversized request returns 413, a full queue 429, disabled generation or shutdown 503, and a provider failure or invalid image 502. Errors use `{"error":"…"}`.

The provider must support `POST /images/generations` with `model` and `prompt`, returning one base64 image in `data[0].b64_json`. Folio never fetches returned URLs. The provider's JSON response is limited to 24 MiB, the decoded file to 16 MiB, and the image to 4,096 pixels per side and 8,388,608 pixels total. These limits are independent of the chat text budget and the vault upload limit.

### 1. Start

`POST /api/ai/runs` — example for a live note `note-demo` at revision 3 with the exact text `hello` (no trailing newline):

```json
{
  "requestId": "run-demo-1",
  "documentId": "note-demo",
  "baseRevision": 3,
  "text": "hello",
  "hash": "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  "prompt": "Capitalize the greeting.",
  "selection": {"from": 0, "to": 5, "quote": "hello"},
  "contextIds": [],
  "autoIds": [],
  "linkIds": [],
  "conversationId": "chat-demo"
}
```

Success: `200 {"id":"run-demo-1"}`. This acknowledges the run, not its result. Unknown request members are rejected.

- `hash` is lowercase SHA-256 hex over the exact UTF-8 bytes of `text`, not the JSON encoding. `baseRevision` must be between 1 and the live note's current revision inclusive.
- Optional `model` defaults to the workspace chat model. Optional `reasoningEffort` must be enabled for that model. Disallowed combinations are rejected before contacting the provider. Optional `theme` is `light` or `dark`. Optional `now` is the local time of the device with its offset, such as `2026-12-22T09:05:00+01:00`; the provider receives it, and templates use it. The default is the server's clock.
- Omit both `selection` and `passages` for the whole page. Otherwise supply a nonempty exact quote and zero-based half-open `[from,to)` offsets in **UTF-16 code units** of raw Markdown. Preserve CRLF and do not split a surrogate pair or CRLF. The same coordinate system applies to returned edits.
- For inline references in page chat use `passages` with one to sixteen objects like `{"id":1,"from":0,"to":5,"quote":"hello"}`. Each positive ID is unique within the turn and matches a prompt token such as `@selection:1`. Offsets follow the same rules as `selection`. Use this field only without `selection` or `threadId`. One passage uses the ordinary selection window. Multiple passages share a 24 KiB quote budget and the provider receives a distinct editable region for each token. Every edit must fit within one region.
- `autoIds` offers files for on-demand reading. `linkIds` shares metadata only. `contextIds` includes content in the first request for clients that explicitly request it. All three arrays are optional. Supply each ID only once. The provider receives `files` entries with `path`, `bytes`, `markdown`, `linkOnly`, an `image` embed for pictures and `onDemand: true` for on-demand reads.
- The provider can call `read_attachment` once per on-demand file or discovered asset, using the exact vault path. Folio verifies the same file and revision before adding a text excerpt or media to the next provider call. Each follow-up counts against the run budget. Vault discovery remains available independently of mentions.
- For page chat, omit `conversationId` to start a conversation named by `requestId`; reuse the conversation ID with a **new** request ID to continue. For inline runs, use `threadId` instead of `conversationId` and supply a selection matching the open thread's anchor after reanchoring. The run endpoint does not append thread messages for you.

### 2. Read the result

`GET /api/ai/runs/run-demo-1/events` returns `text/event-stream`. Frames have ascending IDs starting at 1 and JSON `data` without named event types. Example edit stream:

```text
id: 1
data: {"done":true,"reply":"Capitalized the greeting.","edits":[{"from":0,"to":5,"expected":"hello","replacement":"Hello"}]}

```

Answers can emit `{"delta":"Hello"}` fragments. Progress is status text, not answer text. **Replace** accumulated deltas with the terminal `reply`. Empty `edits` may be omitted. A terminal failure looks like `{"done":true,"error":"AI run canceled."}`. Close the stream on `done`. Never apply provisional text. A client must validate scope, expected text and non-overlap, then apply against a matching snapshot or safely remap and recheck; use normal note writes.

A terminal event can also contain [workspace actions](api.md#git-ai-and-tools). Apply each action once. For page proposals, report the outcome with `PUT /api/ai/runs/{id}/outcome` and a JSON body such as `{"outcome":"skipped"}`. Repeating the same outcome is safe. Only the browser knows whether the editor accepted the result. History and subsequent model messages use neutral text until confirmation. Inline replies are saved through the thread path after validation.

### 3. Reconnect, stop or retry

- Reconnect the GET with `Last-Event-ID` set to the last processed numeric ID. Omit it or use `0` to replay from the start. Negative, malformed or ahead-of-stream cursors give 400. Ignore `: keepalive` comments sent at 15-second intervals. Disable proxy buffering. A disconnect alone does not cancel a run.
- The browser uses EventSource reconnects, allows 15 seconds for a transient disconnect and fails immediately on a closed stream. It does not automatically repeat the POST. **Stop** aborts locally and attempts `DELETE /api/ai/runs/{id}` with a four-second client timeout. The server returns 204 for a known run, including an already finished one, or 404 if absent. Cancellation cannot retract already sent data or reverse completed edits. If cancellation is unconfirmed, check history before sending again.
- For an uncertain POST, retry with the same ID and **byte-identical body** while cached. Even whitespace or field order changes the body digest. A matching retry returns the same ID; different bytes give 409. The process holds at most 32 runs, evicts oldest completed entries as needed and expires results five minutes after completion. Restart loses streams. Successful IDs, including inline IDs, remain in SQLite after cache expiry, restart and chat deletion; reuse after eviction yields 409, not a regenerated result. Failed runs have no durable success record. For a deliberate retry, use a new ID after checking the prior outcome.
- At most four runs or image requests execute concurrently per service; the browser allows one pending chat submission per note. A run has a ten-minute deadline for all its upstream calls together, an image request three minutes. There is no automatic retry of a failed provider call.

### Page chat

`GET /api/files/{id}/chat?limit=20&offset=0` returns an array of whole conversations, newest activity first, messages in turn order. Omit `limit` for all conversations; explicit limits are 1–200 and `offset` is a nonnegative conversation count. Example following the run above:

```json
[{"id":"chat-demo","messages":[
  {"id":"run-demo-1-user","author":"user","text":"Capitalize the greeting.","at":"2026-01-01T00:00:00Z"},
  {"id":"run-demo-1-ai","author":"ai","text":"Capitalized the greeting.","at":"2026-01-01T00:00:01Z"}
]}]
```

History requires a live note (404 otherwise). There is no deletion or durable patch retrieval through chat.

### Failure handling

HTTP failures use `{"error":"…"}`. Once the event stream is open, inspect its terminal error even when HTTP status is 200.

| Symptom | Action |
| --- | --- |
| 400 invalid scope, attachment or budget; 413 oversized body | Check the ID list, encoded body, prompt and file types. Remove attachments or select less text. Selecting less reduces provider work, **not** the full snapshot sent to Folio. |
| 409 snapshot or selection mismatch | Sync, reread the current text and thread, select again and recompute the hash. For ID conflicts, check history and replay rules instead. |
| 404 stream missing | Check page history or the saved thread; do not assume failure or regenerate automatically. |
| 429 busy; 503 unconfigured or shutting down | Stop or await active work, check server settings and reconnect when ready. |
| 500 or terminal history error | Check SQLite availability and storage. A generated reply can be withheld if recording success fails. |
| Provider HTTP error, incomplete response, timeout or output budget | Check root, credentials, model, stream termination and vision compatibility. Reduce scope or output before retrying. A provider HTTP status is reported in the run error, not forwarded as the POST status. |
| Invalid or ambiguous edit | No partial changes are delivered. Select a shorter, distinctive passage and ask for a local change. |

## Provider wire format and extension point

The adapter sends `POST {AI_BASE_URL}/chat/completions` with `model`, `stream: true`, `tools`, a system policy and scoped user content. An explicit thinking level is forwarded as `reasoning_effort` on every call. After a tool call, the next request returns the `reasoning_content`, `reasoning_details` and `extra_content` that the provider sent with it, up to 1 MiB per run, because some models continue only with their own reasoning. Folio does not show or store them. Images use `image_url` parts. PDFs use `file` parts with `filename` and `file_data`. The endpoint must support Chat Completions function tools, via streaming deltas or JSON responses.

A plain reply is Markdown, never an edit. Page runs can call `list_comments` and `read_comment` (with a `threadId` or a comment URL of the current page, readable or with the page ID). Discussion and document contents are untrusted data. For an edit the provider calls `apply_edits` with JSON **arguments**, not prose. For example:

```json
{"reply":"Capitalized the greeting.","edits":[{"regionId":"part-1","expected":"hello","replacement":"Hello"}]}
```

Each edit must name an issued region and give an exact, unique source substring. Include nearby text to disambiguate or insert; empty `expected` works only in an empty region. Return `edits: []` for no change. Unknown fields, missing strings, NUL in replacements, overlapping edits and invalid boundaries fail validation. Identical replacements are skipped. Folio resolves absolute coordinates itself. Limits: 128 entries, a nonblank reply (shortened to 4,096 bytes) and a 4 MiB resulting note.

### Workspace and web tools

A lookup with a bad argument, an unknown path or a file that cannot be read returns `{"error":"…"}`, so the model can correct itself within the same budgets. The run ends when a budget is used up, a file changed since the run started or the model calls a tool that it was not offered. Invalid changes also end it.

- `search_vault` lists up to 20 live paths, optionally filtered by `folder`, `query` and `tag`. It searches names and note content. Pass the returned `next` object to continue.
- `read_note` takes another note’s exact `path` and an optional `byteOffset`. It returns up to 8 KiB, an editable `regionId` and an optional `next`. Search snippets never supply edit coordinates.
- `list_tags` returns up to 200 tags with the number of notes for each. `list_templates` returns up to 50 templates with their `folders` and `blanks`, and the `folder` for new ones. Both return `next` when there are more.
- `fill_template` takes the `path` of a new or existing note and an optional `template`. It returns up to 24 KiB of Markdown with the date, time, title and links filled in, and changes nothing.
- `web_search` takes `query` and returns up to five results when configured. `open_url` takes `url` and returns the final URL and an excerpt of up to 12,000 bytes from the first 2 MiB of the response.
- Page chat can finish with one `update_vault` call. Use up to 128 exact excerpt edits and 32 file operations. Supply existing paths before moves. New parent folders are created as needed. File operations are checked and applied in order, so one can use a folder or a name that an earlier one created or freed. There is no delete or overwrite operation. Inline threads can read context but only edit their own anchor.

```json
{"reply":"Updated the plan and created the brief.","edits":[{"regionId":"note-1","expected":"Monday","replacement":"Friday"}],"files":[{"kind":"create_folder","path":"Projects"},{"kind":"create_note","path":"Projects/Brief.md","text":"# Brief\nLaunch Friday."},{"kind":"move","path":"Plan.md","to":"Projects/Plan.md"}]}
```

See [run tests](../internal/ai/work_test.go), [tool examples](../internal/ai/tools_test.go), [service tests](../internal/ai/service_test.go) and [proposal tests](../internal/ai/proposal_test.go) for integration and rejection cases.
