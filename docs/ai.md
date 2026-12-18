# Folio assistant

**Ask** returns an answer. **Edit** proposes changes to the current note, and **the browser applies them directly by default**. To review first, enable **Settings → Preview AI edits before applying** before sending. The Go service can read context and save chat, but has no note-writing tools. The provider cannot call Folio, run commands or choose a destination file through this interface.

## Using the assistant

- In the page composer, check **Page** or **Selection** and the model before sending. A selection can stay attached to a draft; remove it to use the whole page. Try **Ask** with “Which assumptions does this outline leave unexplained?” or **Edit** with “Shorten this paragraph without changing its links.” Use **Send to AI** or Enter; Shift+Enter inserts a newline.
- Choose **Attach vault file** or type `@` and pick a result for read-only context. Review the attached files, not just the prompt: removing a chip does not redact a path already typed into the prompt. Attachments are not edit targets. **Create note from answer** explicitly creates a separate Markdown note from the reply, not the proposed patches. Choose a folder and name, then **Create**.
- **Page chat history** lets you continue an earlier conversation or start a **New conversation**. Start fresh when changing topics or narrowing sensitive context: earlier replies may quote material no longer selected. **Clear page chat history** removes all conversations on this note, not just the current one.
- For an anchored discussion, select text and choose **Comment**, **Ask AI** or **Edit selection**. In an existing thread use **Reply**, **Ask AI** or **Apply with AI**. Comment and Reply alone do not contact a provider. The inline UI sends the passage and thread, not the page composer's attachments or chat. A detached passage needs a live anchor: select the intended text and use **Reattach here** when reattaching.
- You can draft and comment without AI. Sending to AI requires a live session, connectivity and a configured provider. Trusted devices cache drafts and page conversations locally; offline drafts are not automatically sent on reconnect. The browser saves an inline user message before requesting AI, so it can remain even if generation fails. For threads, attached context or a note without a server revision, it flushes and syncs first.

### Review, apply and undo

**Show changes** compares original and replacement text. With preview enabled, choose **Apply changes** or **Dismiss changes** for the proposal as a whole. Switching notes during a request also prevents direct application on that visit. A successful reply or summary in history is not proof that any change was applied.

The browser checks the returned ranges against the exact snapshot and requested scope, then asks the editor to map the changes onto the live text. Inline edits also require the original open thread and matching quote. If the target has changed and cannot be safely mapped, nothing is applied. Use **Recalculate with current text…**, check the scope and send again. Applied edits go through ordinary [note sync](sync.md).

Use **Undo** on the assistant change to reverse it. Folio attempts to reverse only the changed spans, preserving unrelated typing. If the inverse no longer fits, review **Proposed restoration**; copy the suggested text manually or restore a matching passage and choose **Try undo again**. There is no forced overwrite. The workspace keeps one change card per conversation or thread in memory, not a permanent undo stack. A later proposal can replace it; reload or clearing page chat loses the corresponding cards. Clearing history does not undo edits.

## Configure an OpenAI-compatible provider

Set these on the **server** process, then restart it or recreate the container. Example with a deliberately non-routable API root and a file mounted read-only inside the container:

```dotenv
AI_BASE_URL=https://provider.invalid/v1
AI_MODEL=gpt-6-luna
AI_API_KEY_FILE=/run/secrets/folio_ai_key
AI_MAX_CALLS=32
AI_MAX_OUTPUT_BYTES=65536
```

Replace the root and model with those supported by your provider. Use the API root, not a completions URL: Folio trims trailing slashes and appends `/chat/completions`. HTTP and HTTPS with a hostname are accepted; omit credentials, query and fragment. Use HTTPS outside loopback. Redirects are not followed. The key goes to the configured destination as a Bearer token, even for a local provider. Treat control of this URL as control of where note data and the key are sent.

`AI_API_KEY` is the alternative deployment secret. A nonempty `AI_API_KEY_FILE` takes precedence even when unreadable or empty. Ensure the service can read the file; setting the variable does not mount it. The key and model are trimmed and must be nonempty. The session's `ai` object exposes `configured`, `model` and `endpoint` (scheme and host including port, not the API path or key). Check Settings, then try Ask on non-sensitive text. `configured` checks local settings only, not reachability, model availability, vision support or credentials.

| Setting | Default | Allowed | Meaning |
| --- | ---: | ---: | --- |
| `AI_MAX_CALLS` | 32 | 1–128 | Maximum planned provider calls per run; not a rate limit |
| `AI_MAX_OUTPUT_BYTES` | 65,536 | 1–262,144 | Generated content **per call**, including the entire edit JSON |

Unset or empty budgets use defaults. Invalid or out-of-range values disable AI rather than being clamped. These are byte and call limits, not token or spending guarantees. Folio does not send a provider token cap.

## What leaves the note

The browser sends the **full current Markdown snapshot** to Folio even for a selection, including unsynced text. Folio verifies its hash and selection and reads the live note's path, thread and any requested context from the vault. It does not require the snapshot to equal the stored revision. The provider receives the instruction, document path, scoped content and applicable discussion/context below, not the request's full transport envelope. A selection is an **edit boundary, not a confidentiality boundary**: nearby text, file names, excerpts and previous exchanges can also be sent. No automatic vault-wide search or link traversal occurs.

All text budgets below count UTF-8 bytes, not characters. KiB and MiB are binary units.

| Input | Behavior and limit |
| --- | --- |
| Request | 12 MiB JSON body; note text required, at most 4 MiB, no NUL; nonblank prompt at most 8,192 bytes |
| Ask | One call. Up to 24 KiB of page or selected text. A selection adds up to 512 bytes before and 512 after as read-only context. |
| Edit | One editable region per call, up to 6,144 bytes, plus up to 512 bytes on **each** side from the original note, even outside a selection. Multipart calls include an outline with part numbers and heading labels. |
| Discussion | Most recent contiguous suffix of up to 12 messages and 8,192 bytes of message text. Page chat considers the last seven completed turns of this conversation on this note. Inline runs use the open thread, excluding a matching final user prompt already passed as the instruction. |
| Additional files | Up to six distinct live entries other than this note. Each text source gets `floor(12 KiB / number of attached entries)` per call; images count in the divisor. Notes and supported text attachments are excerpted if necessary. |
| Attachments | At most 2 MiB each. NUL-free UTF-8 `.txt`, `.csv`, `.tsv`, `.json`, `.yaml`, `.yml`, `.xml`, `.html`, `.md`, `.log`; or content detected as PNG, JPEG, GIF or WebP. Images are sent whole as base64 data URLs. Combined raw image bytes × planned calls must not exceed 16 MiB. Use a vision-capable model. |

### Long notes

For oversized **read-only** text, Folio splits into pieces of at most 4,096 bytes or the smaller source budget. It scores case-insensitive prompt word matches, weighting headings more heavily, packs whole excerpts that fit and restores source order. This is not exhaustive reading. Omission notices appear in progress and at the end of the reply. Name a relevant heading in the prompt or select the passage directly if an answer misses context.

For **Edit**, Folio covers the entire requested scope in order. It recognizes `#`-style headings outside fenced blocks, favors paragraph, line and space boundaries in large sections, and combines adjacent small pieces that fit. A long block can still be split. If the plan exceeds the call budget, the request fails **before** generation. Otherwise each part gets a separate sequential call against the original snapshot, not the previous part's output. Attached context and images are repeated. No partial edit set is returned if any part fails. For a rewrite requiring global consistency, work in smaller passes and review transitions.

Page prompts and final replies (including edit summaries, not the patch set) are stored in Folio's SQLite history on success. Inline messages instead belong to the note's threads and are saved by the client. Deleting page chat does not delete threads, device backups, the provider's copies or the completed-request ID ledger. Check your provider's retention policy before sending private material. See [security](security.md).

## Folio HTTP protocol

Use the authenticated [Folio API](api.md), not the provider key. Send the session cookie; POST and DELETE require `Origin` matching the configured Folio origin and `X-Folio: 1`. Use `Content-Type: application/json` for the POST. IDs match `[A-Za-z0-9_-]{1,128}`. Generate a fresh request ID per intentional run, e.g. a UUID.

### 1. Start

`POST /api/ai/runs` — example for a live note `note-demo` at revision 3 with the exact text `hello` (no trailing newline):

```json
{
  "requestId": "run-demo-1",
  "documentId": "note-demo",
  "baseRevision": 3,
  "text": "hello",
  "hash": "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  "mode": "edit",
  "prompt": "Capitalize the greeting.",
  "selection": {"from": 0, "to": 5, "quote": "hello"},
  "contextIds": [],
  "conversationId": "chat-demo"
}
```

Success: `200 {"id":"run-demo-1"}`. This acknowledges the run, not its result. Unknown request members are rejected.

- `hash` is lowercase SHA-256 hex over the exact UTF-8 bytes of `text`, not the JSON encoding. `baseRevision` must be between 1 and the live note's current revision inclusive.
- `mode` is `ask` or `edit`. Omit `selection` for the whole page. Otherwise supply a nonempty exact quote and zero-based half-open `[from,to)` offsets in **UTF-16 code units** of raw Markdown. Preserve CRLF and do not split a surrogate pair or CRLF. The same coordinate system applies to returned edits.
- `contextIds` is optional. For page chat, omit `conversationId` to start a conversation named by `requestId`; reuse the conversation ID with a **new** request ID to continue. For inline runs, use `threadId` instead of `conversationId` and supply a selection matching the open thread's anchor after reanchoring. The run endpoint does not append thread messages for you.

### 2. Read the result

`GET /api/ai/runs/run-demo-1/events` returns `text/event-stream`. Frames have ascending IDs starting at 1 and JSON `data` without named event types. Example edit stream:

```text
id: 1
data: {"progress":"Reviewing section 1 of 1…"}

id: 2
data: {"done":true,"reply":"Capitalized the greeting.","edits":[{"from":0,"to":5,"expected":"hello","replacement":"Hello"}]}

```

Ask can emit `{"delta":"Hello"}` fragments. Progress is status text, not answer text. **Replace** accumulated deltas with the terminal `reply`; do not append it again. Empty `edits` may be omitted. A terminal failure looks like `{"done":true,"error":"AI run canceled."}`. Close the stream on `done`. Neither an EOF nor a partial answer is a successful result. Never apply provisional text. A custom client must validate scope, expected text and non-overlap, then apply against a matching snapshot or safely remap and recheck; use normal note writes, not another AI endpoint.

### 3. Reconnect, stop or retry

- Reconnect the GET with `Last-Event-ID` set to the last processed numeric ID. Omit it or use `0` to replay from the start. Negative, malformed or ahead-of-stream cursors give 400. Ignore `: keepalive` comments sent at 15-second intervals. Disable proxy buffering. A disconnect alone does not cancel a run.
- The browser uses EventSource reconnects, allows 15 seconds for a transient disconnect and fails immediately on a closed stream. It does not automatically repeat the POST. **Stop** aborts locally and attempts `DELETE /api/ai/runs/{id}` with a four-second client timeout. The server returns 204 for a known run, including an already finished one, or 404 if absent. Cancellation cannot retract already sent data or reverse completed edits. If cancellation is unconfirmed, check history before sending again.
- For an uncertain POST, retry with the same ID and **byte-identical body** while cached. Even whitespace or field order changes the body digest. A matching retry returns the same ID; different bytes give 409. The process holds at most 32 runs, evicts oldest completed entries as needed and expires results five minutes after completion. Restart loses streams. Successful IDs, including inline IDs, remain in SQLite after cache expiry, restart and chat deletion; reuse after eviction yields 409, not a regenerated result. Failed runs have no durable success record. For a deliberate retry, use a new ID after checking the prior outcome.
- At most four runs execute concurrently per service; the browser allows one pending submission per note. A run has a ten-minute deadline, each upstream call three minutes. There is no automatic retry of a failed provider call.

### Page chat

`GET /api/files/{id}/chat?limit=20&offset=0` returns an array of whole conversations, newest activity first, messages in turn order. Omit `limit` for all conversations; explicit limits are 1–200 and `offset` is a nonnegative conversation count. Example following the run above:

```json
[{"id":"chat-demo","messages":[
  {"id":"run-demo-1-user","author":"user","text":"Capitalize the greeting.","at":"2026-01-01T00:00:00Z"},
  {"id":"run-demo-1-ai","author":"ai","text":"Capitalized the greeting.","at":"2026-01-01T00:00:01Z"}
]}]
```

`DELETE /api/files/{id}/chat` returns 204 and clears page turns and cached page runs for that note. It returns 409 while a page run is active. Both routes require a live note (404 otherwise). There is no single-turn delete or durable patch retrieval through chat.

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

The built-in adapter sends `POST {AI_BASE_URL}/chat/completions` with JSON `model`, `stream: true` and two `messages`: a system policy and a user message containing serialized JSON. The latter carries `instruction`, `document` and applicable `discussion`, `readOnly`, `imageNames`, `selection`, `readOnlyBefore`, `readOnlyAfter`, `outline`, `editable` and `omissions`. Images switch the user content to a text part followed by `image_url` parts. Discussion and documents are untrusted data, not tool instructions. This is Chat Completions, not a Responses or agent API.

The adapter expects HTTP 200 and one choice per content chunk. It reads single-line SSE `data:` JSON using `delta.content` or `message.content`, or an `application/json` response when streaming is ignored. Empty choice lists are skipped. It requires nonblank output and `finish_reason: "stop"` or SSE `[DONE]`; another nonempty finish reason, upstream error or premature EOF fails the run. The transport reader is capped at 32 MiB and an SSE line or nonstreaming JSON read at `6 × AI_MAX_OUTPUT_BYTES + 128 KiB`.

Ask returns Markdown. **Provider edit output is different from Folio's terminal edits.** For the example, the provider should return one JSON object:

```json
{"reply":"Capitalized the greeting.","edits":[{"regionId":"part-1","expected":"hello","replacement":"Hello"}]}
```

Each call must name its supplied region and give exact, unique, non-overlapping source substrings. Include nearby text to disambiguate or insert; empty `expected` works only in an empty region. Return `edits: []` for no change. Unknown fields, missing strings, NUL in replacements and invalid boundaries fail validation. Identical replacements are skipped. Folio resolves absolute coordinates itself. Limits: 128 entries and a nonblank reply of at most 4,096 bytes per part; 512 resulting edits, 65,536 bytes of combined summary before omission notices and 4 MiB resulting note per run.

To add a Go adapter, implement `provider.complete` in [internal/ai/provider.go](../internal/ai/provider.go) or a sibling file. Accept the cancellation context, policy, scoped `input`, image data URLs and optional delta callback; return the complete text or a safe error. Honor cancellation, output limits and explicit completion, and never expose credentials or raw upstream error bodies. Wire construction and the public configuration summary in [service.go](../internal/ai/service.go) (`New` currently uses the concrete OpenAI configuration). Keep context selection in [scope.go](../internal/ai/scope.go), splitting in [sections.go](../internal/ai/sections.go), and validation in [proposal.go](../internal/ai/proposal.go). No browser provider SDK or vault mutation capability is needed. See [service tests](../internal/ai/service_test.go) and [proposal tests](../internal/ai/proposal_test.go) for integration and rejection cases.
