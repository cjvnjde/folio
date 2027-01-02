# AI protocol

How the browser, the server and the model provider work together. What the assistant can do for the owner is in the [user docs](../docs/ai/chat.md), and how to set up a provider is [there too](../docs/ai/set-up.md).

**One chat, one send action.** This is intentional: there is no mode switch and no approval queue. A comment is an instruction for the assistant too.

**A run only reads.** It can't run commands, or change a file of the vault while it works. Only a picture that it makes, and a file that it [downloads](#files-from-the-web) or keeps from an MCP server, is saved at once, as a new file. Outside of the vault, it can search the web and call the [MCP servers](#other-mcp-servers) of the owner. Its changes are made [when it is over](#how-a-change-is-made): by the browser, or by the server when no browser shows the note. The [tools](tools.md) are the same as those of agents over MCP.

## How a change is made

A finished run leaves its changes in the table `ai_unsaved`, in the same transaction as its turn in the history. Exactly one side makes them:

| Who | When | How |
| --- | --- | --- |
| The browser | It shows the note or the chat, and takes the changes with [`POST /api/ai/runs/{id}/changes`](api.md) | In the editor, through the ordinary save path. The owner sees them at once and can undo them. |
| The server | The browser says that it left both, none takes them within 15 seconds, or the server starts and finds them | As operations with the source `assistant`, in [ai/saving.go](../internal/ai/saving.go). They merge with what was written meanwhile, like the changes of a browser that was offline. An edit has the time when the run began, so where the owner changed the same words after that, theirs stay. |

Whoever takes them first has them. A browser gives a name of its own when it takes them, so it can ask again after a lost answer. The server checks what the browser checks: a file that moved, changed or went away since the run saw it is not touched, and the outcome says so. Each operation has an ID that comes from the run, so that repeating it after a crash saves nothing twice. When the disk refuses a change, everything stays in the table until the next start. No browser gets the changes any more once the server has begun to save them.

**A page can be closed while it has them.** So they stay in the table until the browser says what became of them, and a trusted browser notes [what it owes the server](../web/src/assistant/run/debts.ts) in its private storage, before it takes them and again before the first change. Then one of these happens, with `back: true` in the same request:

| The page is closed | Who gives them back | What the server does |
| --- | --- | --- |
| Before it has begun | It does, while it closes. A browser that stores nothing always does it then. | Saves them like any others |
| Later, or when that request didn't get through | The next page of this browser. First it sends what the page before it had stored. | Saves only what is missing (`begun`). The operations of a browser have IDs of their own, so the server looks at the vault. Changes are made in their order, so all before the last one that is there are made too. An edit that is there already merges with the same one. |

A [Web Lock](https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API) for each answer tells a page that is still at work from one that is gone. What no browser gives back is dropped at the first start after seven days, and the chat then shows it as unconfirmed.

**The moment in which a browser has them** is in [takeChanges.ts](../web/src/assistant/run/takeChanges.ts) alone, from the request that takes them to the one that tells what became of them. It asks once whether it should take them, right before that first request. After that they are its own to make, also when the owner has left the note, because nobody else does as long as the page is there. [applyAnswer.ts](../web/src/assistant/run/applyAnswer.ts) makes them, and doesn't know who should.

**Only the browser** can draw on a picture and drive its own UI (`control_app` -> `RunEvent.ui`). Picture marks are skipped when the note was left. UI actions (opening a note, file, folder, chat or dialog, jumping to a place, toggling layout/preferences, opening Find, or exporting a PDF) change nothing in the vault and are not stored in `ai_unsaved`; they run only in the browser tab currently viewing that chat or note after any vault changes succeed, and are silently skipped when closed or backgrounded.

The browser checks returned ranges against the submitted Markdown and requested scope, then maps them onto the live text. A comment needs its passage, but its answer can change more than that: see [comments](#comments). Two answers can write at the same place, such as the end of a note. New lines then go after what came there first ([beside.ts](../web/src/editor/text/beside.ts), and [Beside](../internal/merge/beside.go) when the server saves). A part of a line doesn't, because it can be the same correction twice. If an edit can no longer be applied safely, check the current selection and ask again. Use Undo in the editor or [version history](../docs/organize/version-history.md) to recover earlier text.

For changes across notes, the browser checks identities, places and excerpts first, and for trash, restore and text files also the revisions. When another note has a newer text than the run saw, the browser reads the older one from the history, checks the edits against that, and finds their passages in the newer one, like in the open note. If one of them changed meanwhile, is there more than once, or the older text can't be read, nothing of the answer is applied. It applies the current edit, other note edits, file operations in their order, then changes of canvases, text files and comments. The server keeps the same order. File operations use normal sync and can finish separately. Check each affected note if a run stops partway through. Undo for another note is available while its editor state remains in the recent-note cache (six notes up to 512,000 editor characters each). History is available after sync. Use a move or rename to reverse a file operation.

**What comes back in the same answer** can change in it too, although nothing is restored until the answer is done:

| The model | What it reads meanwhile | How it is made |
| --- | --- | --- |
| Restores a file or folder from the trash, and changes what is in it | The version in the trash | The edits of a note come right after the `restore` that brings it back. Those of a canvas or text file come at the end, like all others. |
| Goes back to an older version of a note or text file | That version, with the earlier changes of the answer gone | An edit from the present text to the older one, so more edits can follow and it merges with what was written meanwhile. If nothing else changes in a text file, it is a `restore` with a `revision`, which brings back the exact bytes. |
| Goes back to an older version of a canvas | That version | A `restore` with a `revision`, or an `edit_canvas` with one when more is drawn. Both are refused when the canvas changed since the run saw it: an older version would take away what others drew. In an open canvas it can be undone. |
| Copies one of these | | `copy` or `create_canvas` with the `revision` to copy, which nothing can change any more. |

One case is still refused with `not_saved`: to go back to an older version of a text file and edit it, when the present file is not in UTF-8 or too long to edit. Its edits would have no text to start from, and the browser could not check them. Going back alone works.

Chat records the outcome. A pending proposal appears as unconfirmed, a stale edit as skipped, and a partially applied plan as partial. Applied means that the change was made. When the browser made it, check **Synced** separately for server persistence. The [edits of the open note](#page-chat) that it made stay with the answer, also in a comment, so that the owner can compare the text later.

## The provider

Use the provider's API root, not a completions URL. Folio auto-detects native protocols from the hostname (`openrouter.ai`, `api.anthropic.com`, `generativelanguage.googleapis.com` — including legacy `/v1beta/openai` roots when `protocol` is unset/`auto`), or honors an explicit `protocol` (`openai`, `openrouter`, `anthropic`, `gemini`). All four protocols are routed through a single multi-provider `github.com/maximhq/bifrost/core` runtime ([bifrost_hub.go](../internal/ai/bifrost_hub.go), backed by `schemas.Account` and `CustomProviderConfig` so multiple providers of the same protocol coexist and reload dynamically). Every Bifrost outbound call flows through Folio's in-process loopback bridge ([bifrost_bridge.go](../internal/ai/bifrost_bridge.go)) into Folio's hardened `net/http` client (no redirects, response size limits, `secrets.SafeDialer` / `LOCAL_HOSTS` enforcement for Settings providers, canonical sorted JSON for prompt caching, and `ai_call_logs` capture). OpenAI/OpenRouter use `/models`, `/chat/completions`, `/responses`, `/embeddings`, `/audio/transcriptions`, `/images/generations`, `/images/edits` or `/images`, and `/alpha/decisions` or `/decisions` (with `Authorization: Bearer`); native Anthropic uses `/v1/models` and `/v1/messages` (`x-api-key`, `anthropic-version: 2023-06-01`); native Google Gemini uses `/v1beta/models`, `:streamGenerateContent?alt=sse`, `:generateContent` (including image generation/editing and voice transcription), `/v1beta/decisions`, `:embedContent` / `:batchEmbedContents`, and `:predict` for Imagen (`x-goog-api-key`). Use HTTPS outside loopback. Omit credentials, query and fragment. A nonempty `AI_API_KEY_FILE` takes precedence over `AI_API_KEY` even when unreadable or empty. Mount the file where the server can read it.

The enabled models of all providers are saved together in the workspace database (`ai_workspace_models`), with a hash of the address of each provider, so that the models of one whose address changed are dropped. The session returns the providers with their status and the enabled choices, not a live capability check. Saving checks the live catalog, and keeps the saved models of a provider that is turned off or doesn't answer. Invalid or out-of-range budgets turn AI off rather than being clamped. They count bytes and calls, not tokens or money.

`open_url` fetches public HTTP and HTTPS pages on their standard ports, without scripts or cookies. It checks each redirect and connects directly to public addresses only.

## What is sent to the provider

[Image generation](#generate-one-image) sends only the image prompt and chosen image model, also for a [picture for a note](#a-picture-for-a-note). A generated page icon sends only its description, inside a fixed icon prompt. [Emoji suggestions](#suggest-emoji) send only the words typed in the icon search. [Suggested words](#suggest-the-next-words) send the title and the text near the caret, and come from writing alone. So does the text of changed notes for the [search by meaning](#search-by-meaning). Both are off until the owner chooses a model for them. [Image comments](#image-comments) add the picture, including any embedded metadata, and a list of the marks drawn on it. To repaint it, the picture also goes to the image model. The following scope rules apply to chat and comments.

The browser sends the **full current Markdown snapshot** to Folio even for a selection, including unsynced text. Folio verifies its hash and selection and reads the live note's path, thread and any requested context from the vault. It does not require the snapshot to equal the stored revision. The provider receives the instruction, your local date and time, document path, scoped content and applicable discussion/context below, not the request's full transport envelope. In a chat, a selection limits the editable range **on the current page**. In a [comment](#comments), it only says what the comment is about. The provider can also receive nearby text, previous exchanges, search hits, paths and content from elsewhere in the vault. Use a provider you trust with the workspace.

All text budgets below count UTF-8 bytes, not characters. KiB and MiB are binary units.

| Input | Behavior and limit |
| --- | --- |
| Request | 12 MiB JSON body; note text required, at most 4 MiB, no NUL; nonblank prompt with no separate length limit |
| Scope | The current page, a single passage with up to 512 bytes of context on either side, or up to 16 separate passages totaling 24 KiB. With passages, a page of up to 24 KiB goes along as `wholePage`, only to read. Of a longer one the model looks up what is around them. The active color scheme informs HTML generation. |
| The owner | The [instructions and memory](#instructions-and-memory) of the owner, in chats, comments and scheduled tasks. |
| Projects | The [project notes](#project-notes) of all folders around the note or chat folder: up to 8 KiB each and 24 KiB together. A chat has each version [only once](#once-in-a-chat). |
| Skills | The auto-discovery catalog of [skills](../docs/ai/skills.md) in `Skills/` whose `description` is set, `manual` is false, and `folder` matches the active place (up to 64 skills / 8 KiB, sent [once in a chat](#once-in-a-chat)). Skills invoked explicitly with `/` are preloaded into `activeSkills` (up to 16 KiB each, 32 KiB together) and logged in activity. |
| Folder index | In a [chat in a folder](#chats-in-a-folder), the folder path and up to 80 files inside it (up to 8 KiB, with each note's `description`), sent [once in a chat](#once-in-a-chat). |
| Instructions of the note | The property [`instructions`](#instructions-of-a-note) of the note that the run is about: up to 8 KiB, also when the text of the note doesn't go along. |
| Open file | The name of [the file that covers the note](#an-open-file), the page of a PDF and what is selected, but not its contents. |
| Parts of files | [What the owner points at](#what-a-message-points-at) in a PDF, a picture, a table, a text file or a canvas: up to 16 together with the passages of the page, and 24 KiB of words. The file around them goes along too. |
| Comments | The assistant can read discussions of any note on demand, and change them when you ask. In a comment, it can't change the discussion that it answers in. |
| Discussion | Page chat: [the whole conversation](#what-a-chat-remembers), or its summary and everything after it. Inline runs: the open thread, up to 256 KiB, excluding a matching final user prompt already passed as the instruction. |
| Attachments | Up to six distinct referenced files or discovered assets. Separate note lookups share the tool history budget. Each shared text source gets `floor(12 KiB / (count(autoIds) + count(contextIds)))` per call for prompt attachments. Additional discovered text assets get 2 KiB each. Shared images count in the divisor. Notes and supported text attachments are excerpted if necessary. |
| File metadata | Any live note or attachment. Uploads follow the vault limit (`UPLOAD_LIMIT_MIB`, default 64 MiB). Markdown uploads follow the 4 MiB note limit. |
| File contents | NUL-free UTF-8 text, data, SVG source, common source files, PNG, JPEG, GIF or WebP, and PDFs up to 64 MiB, which go along [as text](#pdfs). A text in `contextIds` can have 2 MiB. All others are read in parts and can be longer. Pictures need a model that can see. All that go along with one request can be 20 MiB, with [those of earlier messages](#what-a-chat-remembers). Then the oldest ones make room. |
| Larger pictures | For PNG, JPEG, GIF and WebP over 2 MiB, Folio can send a JPEG preview of the first frame, up to 1,600 pixels on its longest side and turned upright. The original stays in the vault. Decoding is limited to 64 MiB of input, 32 megapixels and 32,768 pixels per side. |

### Long notes

Folio sends the entire page or selection when it fits in 24 KiB. For larger scopes, the model receives line and byte counts and can search and read the submitted snapshot. Name a heading, quote distinctive text or select a smaller passage to help it find the right section.

The model finds its way with [`grep`](#search) and `outline`, and gets up to 32 KiB of text from each `read`. So one call is enough for a note that would go along as a whole.

### Long work

A run can take hours and read more than the model can hold. It has no limit of time, money or text. [room.go](../internal/ai/room.go) and [asking.go](../internal/ai/asking.go) make that work:

| When | What Folio does |
| --- | --- |
| The provider has a problem that can pass: a 408, 429 or 5xx, also as the `code` of an `error` in a stream, a cut stream, 15 minutes of silence, or an hour with nothing but keepalive comments | It asks again, up to 14 times in about ten minutes, or when `Retry-After` says so. What arrived of the answer goes away. Three times silence or half an answer is enough. |
| … and the last try got no answer at all | It goes on asking every five minutes, for a day. The progress says since when there is no answer, and when the next try is. A scheduled task fails instead, because it has a [time limit and tries of its own](#scheduled-tasks). |
| The provider of the model is turned off or was removed | The run ends at once and says so (`errProviderOff`). Nothing was asked, and asking again can't help. |
| The provider blocks the answer because of its rules: `content_filter`, `refusal` of Claude, or a reason of Gemini such as `SAFETY`, also for a picture or a recording | The run ends at once and says so (`errBlocked`). The same words are blocked again, and each try costs money. What arrived is kept like that of any other answer that failed. |
| The answer reaches the most that the model writes at once (`finish_reason: "length"`) | The model goes on where it stopped, and Folio puts up to 10 parts together: [cut.go](../internal/ai/cut.go). It takes back the last word, because nobody knows whether that was whole or what came after it, so the text streams one word behind. Of calls that were cut off, none is made, and the model makes them again with less text in each. Three times in a row without any text is an error. |
| A request is over [the limit of the model](#compaction) | The oldest results of tools over 1 KiB get a short remark in their place, down to a third. The two latest steps stay. The model is told in advance to write down what it needs. |
| The provider says that a request is too long | The same, and then [compaction](#compaction) |
| The model makes the same call with the same result, for the third time since results were last cleared | It gets `repeated` instead of the result |
| … for the sixth time, or 20 calls in a row failed | It has to answer now |
| `AI_MAX_CALLS` is reached, 1,000 by default | It has to answer now. This is only for a run that is broken in another way. |

It has to answer means: the results of the next calls say `lastStep`, that it can't use tools again, and the call after them has `tool_choice: "none"`, because not every model listens. So the work ends with an answer and not with an error.

Clearing is rare and takes much at once on purpose. Everything after the first change is read anew by the provider, and not from its cache. When the chat before the message takes most of the room, Folio [summarizes](#compaction) it first: results would be cleared every few steps otherwise.

**A run that failed keeps its steps** until seven days after it began. `POST /api/ai/runs/{id}/continue` lets it go on after the last one. The next message in the same chat or thread gives it up, but [knows what it did](#what-a-chat-remembers). It also goes with a note that is deleted for good, because its request has the text of the note. A run that still works on such a note stops.

#### The cache of the provider

A provider reads what it has seen before for a tenth of the price or less, but only when a request starts with exactly the same bytes. So nothing before the latest message may change:

- Every request is written with its fields in the same order.
- The instructions and the list of tools stay the same in a chat. What changes, such as the time, is in the message. A change of the page, the memory or a project note comes [with the next message](#once-in-a-chat), and the old text stays where it was.
- For an hour, a chat goes on **as it was sent**, with old pages, results, pictures and thinking. `ai_turns.sent` has that. After that, or with another model, the [transcripts](#what-a-chat-remembers) take over for good: they are shorter.
- OpenRouter gets `session_id` so a chat stays with one provider, and other endpoints get `prompt_cache_key` (hashed if over 64 bytes). Claude models get top-level `cache_control` on any provider or proxy. If a strict endpoint rejects any of those optional fields with HTTP 4xx, Folio strips it, remembers that for the endpoint/model, and retries.

`TestTheNextMessageStartsLikeTheLast`, `TestPicturesStayInTheChat` and `TestASummaryIsTheNextMessageOfTheChat` watch over it.

#### What an answer cost

Each request asks for its `usage`. [prices.go](../internal/ai/prices.go) makes money of it, with the first of these that is there: `usage.cost` of the provider, the price of the owner in `ModelSettings.prices`, `pricing` in the provider's `/models`, and the list of [models.dev](https://models.dev) by the plain name of the model. So `work/claude-opus-5-6(high)` of a proxy finds the price of `anthropic/claude-opus-5.6`. An alias that only the proxy knows needs a price of the owner. A provider that tells no tokens gets an estimate from the bytes.

`cost` in the last event and in the history has one line for each role and model, and `soFar` the whole chat until then, with all versions. Runs that ended without an answer, tries that broke off and the name of a chat are in neither. The list is downloaded once a day and kept in `ai_market`. No name of a model leaves the server for it. `AI_PRICE_LIST=off` turns it off.

### What a chat remembers

**A model gets what the owner sees.** Every answered message of a page chat, in the [version](#versions-of-a-message) that shows, goes along with the next one, in turns of the provider's format: the owner's message, the calls of the assistant with their results, and its answer. There is no limit to the number of messages.

Folio saves this transcript with each turn. It is what a later message gets, once [the cache](#the-cache-of-the-provider) is cold. It leaves out what is only true for one message or only useful to one model:

| Left out | Why |
| --- | --- |
| The text of the page, unless it was a selection or passages, and the changes of it | The next message has all of it [again](#once-in-a-chat), as it is now. |
| The model's thinking, and what its provider signed | Another model can't use it. |
| The text of a [topic](tools.md#the-guide) | The instructions have it from the next message on. |

The project notes, the folder index and the instructions of the note stay in it, because a chat has them [only once](#once-in-a-chat).

Turns from before Folio kept transcripts go along with their message and answer.

**Pictures stay in the chat** as the model saw them: those that the owner sent along, pages and details of a PDF, and what a tool showed. [seen.go](../internal/ai/seen.go) keeps a copy of each in `ai_pictures`, once for all messages that have it, and a transcript names it by its hash. So it goes along at the same place and with the same bytes, also when the file has changed or is gone. `ai_seen` tells which turn or attempt has which picture. Triggers delete what no message has any more, when a chat, a note or an old attempt is deleted.

- A picture or a long text that an earlier message has is not sent again. The message names it in `imagesInEarlierMessages` or `omissions` instead. When that earlier message goes into a summary or loses its pictures, it goes along again.
- All pictures of a request can be 20 MiB. Beyond that, the oldest ones become a remark for good until 15 MiB are left, a whole message at a time. The model can look at them again. It is rare on purpose, for [the cache](#the-cache-of-the-provider).
- When a model turns down a request with pictures, Folio asks it again with remarks in their place, also for those of earlier messages. The chat keeps them for the next model. Those of the latest message stay, so the owner gets the error.
- A summary stands for the pictures too. It is made while the model still sees them, unless the chat [is too long](#compaction) for that.

**An answer that failed or was stopped** is not in the chat on the screen, but the next message goes on from it: the model gets the message, the calls with their results and the text until then, with a remark about how it ended and that its changes were not saved. The first line under **Worked for …** tells the owner so. [attempts.go](../internal/ai/attempts.go) keeps this in `ai_attempts`, like a turn, until the next answer at the same place in the chat. That turn has it in its transcript from then on. Without another answer, it goes after seven days, or with the chat or the note. Comments and scheduled tasks have none.

### Instructions and memory

What the owner wants in every chat is in two tables of the app's database, not in the vault: `ai_personal` with the instructions and the switches, and `ai_memories` with one line per fact, up to 200 of 300 characters. A line can have details, up to 4,000 characters of Markdown. [memory.go](../internal/ai/memory.go) has all of it.

| | Where the model gets it | Why there |
| --- | --- | --- |
| Instructions, up to 4,000 characters | In the system message, before the basics of the guide | They are the owner's words and may direct the model |
| Lines of memory | As `memory: {id, text, more?}[]`, [once in a chat](#once-in-a-chat) | They are data, and they change: the messages before stay the same for the provider's cache |
| Details | From the tool `read_memory`, for a line with `more` | All of them together can be long, and few of them matter for a message |

**It should remember little.** `rememberPolicy` lists what belongs in the memory, says that most messages need no call, asks for at most one new line for a message, and to correct a line instead of adding a similar one. A model follows that well but not always, so try changes of the text with several messages: some to save, some to skip and some that change a line.

**Only a chat can remember**, with the tool `remember`: comments and scheduled tasks have no place to show what they saved. A run keeps its lines to itself and saves them in the transaction of its answer, so a run that fails or is stopped saves nothing. A line that the owner changed or deleted meanwhile stays like that. IDs come from the ID of the run, so a run that [goes on after a restart](#a-run-goes-on-by-itself) doesn't save twice.

The last event of the run and the chat history list in `remembered` what an answer saved, with the text as it is now, and what it forgot. A line that was deleted since is left out. With the switch off, the model has no `remember`, but still gets the lines.

### Once in a chat

A chat has each thing once, and a later message has only what changed since. [once.go](../internal/ai/once.go) leaves out the rest: `sendOnce` compares what a run has with what the model got before.

| | When it changed |
| --- | --- |
| The text of the page, in `editable` or `wholePage` | First sent with compact `line#hash\|` anchors (`anchored: true`, stripped losslessly by `hadBefore` in [once.go](../internal/ai/once.go)), then `changes: {line, old?, new?}[]`, or the whole anchored text again when at least half of it is new. Otherwise `unchanged` |
| Memory | The lines that are new or different, and in `forgottenMemory` the IDs of those that are gone |
| MCP servers | The whole list |
| Project notes, skills catalog, and the instructions of the note | All project notes, scoped skills (`skills`, `aboutSkills`), or note instructions as they are now. `aboutProjects`, `aboutSkills` or `aboutNoteInstructions` says when they replace earlier ones or none are left |
| Folder index | All indexed entries of the chat's folder, as they are now (`folderEntries`, optional `folderEntriesMore`), whenever files inside the folder are added, removed, renamed or change `description` |
| [Files and pictures](#what-a-chat-remembers) that go along | Again, as they are now |
| Other notes and files that the model read or changed | Only their paths, in `changed` |

What stays in each message is short and only true for it: the time, the look of the app, the path of the page, the chat folder, the open file and the paths of the canvases in the text.

**What the model has is read from the messages before**, up to a [summary](#compaction), by `hadBefore`. So it is right for each [version](#versions-of-a-message) of a chat, after a stopped answer, for a run that goes on, and for a cold chat. Its transcripts have project notes, the folder index and the instructions of the note, but not the page, the memory and the servers, which then go along again. When a copy is missing, all of it goes along.

**The model knows what it wrote itself.** `leftPage` keeps the page as an answer left it, in `ai_turns.sent`. The next message says `unchanged` if it still is like that, and otherwise what the owner changed or undid. That works only for tools that change nothing else in the text, such as `patch_note` and `write_note`: others can change the page in their own way, and then the next message has these changes.

**The model hears which files changed**, and reads them again only when it needs them. Results of `read`, `read_asset`, `create_note`, `patch_note` and `write_note` have a short `hash` of the file, and so do `files` and `parts` whose content goes along. `hadBefore` collects them by path, and `sendChanged` compares them with the files when the run begins:

- `changed` has the paths of those that are different or gone. A file with another name counts as the same. The owner changed them, undid a change of the assistant, or it changed them with another tool.
- The model hears it once. The file counts again after it was read again.
- A result without a hash, from an older chat, counts as changed. A result that was [cleared](#long-work) doesn't count.
- The open page is not among them, unless it is too long to go along.
- Canvases have no hash, because the browser finishes a drawing. [policy.go](../internal/ai/policy.go) says that they, and results of a search, can be out of date.

Comments and scheduled tasks have no earlier messages of this kind, so they always get everything. A helper gets only its task.

Coding assistants work in the same way: a file that they read stays in the chat, and they hear of changes to it. Codex and opencode do the same with their instruction files, while Claude Code keeps those from the start until the chat is compacted.

### Project notes

A note with the name `Project` makes its folder a project: the name is all there is, no property and no table. [projects.go](../internal/templates/projects.go) and [projects.ts](../web/src/vault/projects.ts) have the same rule. Case and an emoji in front make no difference, and notes in `Templates`, `Skills` and `Automations` never count. The text is free: Folio looks for no headings in it, and a new one is empty. Only the hint of the editor in [displayMode.ts](../web/src/editor/displayMode.ts) says what to write.

In the file tree, the folder stands for its project note, which has no row of its own: `rowPath` in [tree.ts](../web/src/navigation/tree.ts) says which row an entry has. Only one at the root has a row.

`showProjects` in [projects.go](../internal/ai/projects.go) finds the project notes of **all folders around** the note. They go along with a message as `projects: {path, text?, more?}[]`, with the widest folder first. For a [chat in a folder](#chats-in-a-folder) it goes by the chat's folder (and also by any note open beside it, whose projects come last and count more; closing the note drops the note's projects again). For a scheduled task it goes by the target, for a message that names [folders](#folders-in-a-message) also by those, and for a chat without a note by the files that the owner sent along with this message or an earlier one, and always by the root.

- They are the owner's words, so `aboutProjects` in [policy.go](../internal/ai/policy.go) tells the model to follow them. They are no request, and the model must not save them as memory: try both after a change of the text.
- They change often, so they are not in the system message.
- The closest ones get the room first. One that is too long has `more`, and the model can `read` the rest.
- A project note that is open itself is there twice, with the text from the editor. Only as `editable`, the model took it for a page and not for something to follow.
- Each one is in the activity of the answer, so the owner sees what it goes by.

#### Instructions of a note

The property `instructions` of a note says how to work with this one note. `Instructions` in [instructions.go](../internal/templates/instructions.go) reads it: a text, or a list of texts. Another kind of value doesn't count. When the YAML is not valid, `omissions` says that they were left out.

- It goes along as `noteInstructions: {text?, more?}`, from the text of the editor. So it is there with unsaved changes, with a selection, and for a note that is too long to go along.
- It counts for chats and comments on the note, and for a scheduled task that writes to only this note. In any other note, the property is data.
- The message of the owner comes first, then the note, then the closest project, then the wider ones, and last the instructions in the settings.
- The model changes it only when the owner asks. In a scheduled task, `limited` refuses that.
- It can name [MCP servers](#other-mcp-servers) with `@`. A field can't show labels, so [ServerMarks.tsx](../web/src/editor/properties/ServerMarks.tsx) puts the same text with the labels in the place of the field.
- In the table of properties, a text of several lines is a `|` block in the file.

Agents get nothing by themselves. The [basics of the guide](tools.md#the-guide) tell them to read the project notes and the instructions of a note first.

#### Compaction

When a chat gets too long, a summary takes the place of older messages, for the model only. This happens by itself before a message. Once a chat fills at least 15% of the model's compaction limit (`room(window)`), a quiet ring beside the model picker shows the usage (`contextUsed` / `contextLimit`, turning amber at 80%+) and lets the owner manually trigger in-place compaction (`POST /api/ai/chats/{id}/compact`, with an optional focus instruction) or start a fresh chat seeded with a distilled brief (`POST /api/ai/chats/{id}/handoff`, leaving the original chat intact):

| When | What stays word for word |
| --- | --- |
| The request is over the limit of the model | The latest turns, up to 20,000 tokens |
| The provider says that the request is too long | The latest turns, up to an eighth of the request. Then Folio sends it again. |

**The limit** separates a **soft compaction cap** (`room(window)`) from the model's **hard physical ceiling** (`hardRoom(window)`). `hardRoom` is the window of the model without the room for its answer: ¾ of the window, and from 400,000 tokens on all but 128,000 (so a 1,050,000-token model has a 922,000-token hard ceiling). `room` caps that at **256,000 tokens** (`softRoom`) so large-window models (400k–1M+) compact before context rot, latency and prompt costs build up — while smaller windows (≤ 256k, up to 341k) keep their full ¾ `hardRoom`. A single turn that genuinely cannot shrink below 256,000 tokens (for example, a huge attachment) may spill up to `hardRoom` without thrashing the prompt cache on small tool outputs (clearing only once a full `softRoom/2` batch accumulates, or at `hardRoom`), and then auto-compacts on the next turn. Folio asks the provider's `/models` for `context_length`, only when a chat gets over 16,000 tokens, and assumes 128,000 when it isn't there.

**How long a request is** comes from the provider, which counts the tokens of each one. For a new request, Folio takes four bytes for each token and corrects that by how far it was off the last time (`scale`). The correction is saved with the turn for the next message, as long as [the cache](#the-cache-of-the-provider) is warm.

**The summary is asked for as the next message of the chat**, with the same instructions, tools and thinking level (`sumUp` in [earlier.go](../internal/ai/earlier.go)). So the request starts like the ones before it and is mostly read from the cache, and the model sees everything that it saw then, also whole results and its own thinking. When it calls a tool instead, Folio asks once more with `tool_choice: "none"`, which can lose the cache at some providers.

This can't work after a change to a model that reads less than the chat has, or that can't see the pictures in it, or when the provider blocks the chat. Then `sumUpParts` makes the summary part by part in requests of their own, from the messages and the first 2 KiB of each call and result, without the thinking.

A summary starts from the one before, so nothing gets lost on the way. It is stored with the last turn that it stands for, and that turn's message and answer also go along, up to 8 KiB each. When it fails, the message fails too, and nothing is changed.

**Nothing is deleted.** With `search_chats` and `chat: "this"`, the model searches and reads the turns that the summary stands for, with the results of the tools as they are in the transcripts (`lookBack` in [recall.go](../internal/ai/recall.go)). `aboutSummary` beside the summary tells it so. In the instructions, a model overlooked that and said that it no longer had the words.

Page prompts, transcripts, summaries, final replies and the edits of the open note are stored in Folio's SQLite history on success. Inline messages instead belong to the note's threads. The client saves those of the owner, and [whoever makes the changes](#how-a-change-is-made) the reply. Only [what was done](#comments) for an inline answer, and its edits, are in the history. Starting a new conversation retains earlier chats. Check your provider's retention policy before sending private material. See [security](security.md).

## Folio HTTP protocol

Use the authenticated [Folio API](api.md), not the provider key. Send the session cookie; POST and DELETE require `Origin` matching the configured Folio origin and `X-Folio: 1`. Use `Content-Type: application/json` for the POST. IDs match `[A-Za-z0-9_-]{1,128}`. Generate a fresh request ID per intentional run, e.g. a UUID.

### Block sizes

For visual changes the provider calls `resize_block` with the note `id`, an excerpt that is in the block, and its [new sizes](api.md), for example `{"id":"Main.md","expectedText":"| City | Month |","equalColumns":true,"heightScale":1.25}`. An answer can change sizes and the text together, in any order, also for a block that it just wrote, and in any note. The server parses the block from Markdown, validates the layout, and keeps the place of each size up to date while the text changes, so in the last event it is a place in the text with all edits. When a later edit removes the block, the size goes too, and the model hears about it. When the note is open in the browser, it checks the snapshot and selection, resolves the blocks and applies the text and the sizes in one undo step with live DOM measurements. When the note is closed, left, or is another note, the server-computed `KeptSize` is saved directly to `folio_sizes` and [syncs](sync.md#sizes-of-blocks) to all devices without changing the Markdown.

### Comments

A comment is a run with a `threadId`, and nearly a turn of the chat: the same tools, [MCP servers](#other-mcp-servers) and [ways to make a change](#how-a-change-is-made). `threadPolicy` in [policy.go](../internal/ai/policy.go) tells the model that the instruction means the passage, unless it says something else. These are the differences:

| What | Why |
| --- | --- |
| No `ask_owner`, `update_plan` and `remember` | A comment is short, and has no place for them. |
| The model always gets [everything](#once-in-a-chat), and the discussion as text | A comment has no transcript. Its messages are in the file of the thread, which can be in Git. |
| It can't trash its own note, and can't reply to, resolve or delete its own discussion | The answer goes there. |
| Marks on a picture don't go together with another change of the note | See [image comments](#image-comments). |

**The passage follows its words.** An edit that takes in an end of the passage can take the words away that the comment is about. Then the passage becomes all that came with this edit, and when nothing is left, the comment has no passage. `followed` in [saving.go](../internal/ai/saving.go) and `retarget` in [changes.ts](../web/src/assistant/run/changes.ts) have the same rule. For any other edit, the passage moves as it does when the owner writes.

**What was done** is in `ai_turns` like that of a chat, but without the words of both sides. `GET /api/files/{id}/chat/activity` returns it by the ID of the answer.

**The field** is that of the chat: [useMessageField.ts](../web/src/assistant/field/useMessageField.ts) and [MessageControls.tsx](../web/src/assistant/field/MessageControls.tsx) have what both share, and [CommentField.tsx](../web/src/assistant/comments/CommentField.tsx) leaves out the model, parts of the page and a new chat.

### Image comments

Right-click a local PNG or JPEG and choose **Comment**, or use its comment icon. Markdown images, wiki embeds and HTML `<img>` tags share one input. The comment is an ordinary [run](#1-start) with a `threadId`, and goes on when the app is closed. Its `selection` is the link to the picture, and `picture` has the `id` and `hash` of the file and the `marks` that are drawn on it already. The server checks both, and answers 409 when the picture is another one by now. The model gets the picture, its size in pixels, the marks and the messages of the thread. It needs vision and function tools.

Only here, the model has two more tools. [ai/image_comment.go](../internal/ai/image_comment.go) has the rules for them:

- `draw_on_image` puts up to 64 lines, arrows, rectangles, ellipses, pen or highlighter strokes and text labels over the picture. Points use a grid from 0 to 1000 on each axis of what the picture shows, so without the parts that are cropped away. Sizes are named, and so are the eight colors of the toolbar; any other color is a code such as `#1d7874`. `remove` lists the IDs of earlier marks to delete or replace. The answer has them as an edit with `draw`. The browser draws them and saves a copy like **Edit image** does, so you can change each one by hand. When no marks remain and the picture is neither cropped nor turned, it points the link back at the original. This needs the open note, and no image model.
- `edit_image` repaints the picture. The server sends the instruction and the picture to the default image model, saves the result as a new attachment, and changes the link in the note like any other edit. After a restart it does not paint a second time. It counts toward the pictures that a run may make.

Either can go together with a [new size](#block-sizes), but not with the other: the browser draws on the picture that the comment is about, and not on a copy that nobody has seen yet. `draw_on_image` can't go together with any other change of the note either. Either way, the original stays in the vault, and the reply links both files. If the link is no longer there, Folio skips the change. Turn off AI on this device to save comments without sending images to a provider.

### Canvases

In chat and in comments, the assistant can do on a [canvas](../docs/write/canvases.md) what you can: add boxes, ellipses, diamonds, text, arrows, lines, pen strokes and pictures from the vault, and move, resize, rotate, restyle, connect, group, reorder and remove what is there.

`read_canvas` returns the shapes with their places, and `edit_canvas` adds, changes and removes some of them by ID. The server can't draw, so it sends each call to the browser as a `canvas` event with all changes of the run so far. The browser makes them on a copy and answers with the places of the shapes, what overlaps, and a PNG of up to 1,400 pixels in the colors you see. The model gets the picture too and can correct its work. Pictures count toward the media budget of the run, and only the newest one of each canvas is sent. If the model refuses pictures, Folio continues without them.

Nothing is saved while the run works. Its last event has one action for each changed canvas, `edit_canvas` or `create_canvas`, and the browser makes the changes on the current version of the file. When an [agent](mcp.md#canvases) draws, any browser with Folio open does this part, and the server saves the result at once. Shapes that someone else changed meanwhile stay as they are. On a canvas that is open over the page, Undo takes a change back. For others, use the [version history](../docs/organize/version-history.md) of the file.

The page has to stay open while the assistant works on a canvas. The browser also sends back the changed file, so that the server can save it when the page is closed later. After 45 seconds without an answer, the model is told that the canvas could not be opened.

### Sheets

`read_asset` shows a [sheet](../docs/write/sheets.md) in the form of its file, with the result and the look of each formula beside it. `edit_sheet` takes the same form with only what changes ([edit.go](../internal/sheet/edit.go)). The server has the engine, so this needs no browser.

- **The answer** has the `results` of the cells that changed, the `errors` of formulas, and `replaced`: what was in the cells before, so that a model notices when it wrote over a row instead of adding one.
- **A change** becomes an `edit_file` with one edit for the part of the text that differs. In an open sheet it is one step to undo. A new sheet is a `create_file` with its whole text, and it comes before the edit of the note that shows it.
- `patch_note` works on a `.sheet` file too, but is refused when the result is no sheet.

### An open file

A canvas, a sheet, a PDF, a table, a text file or a web page can [cover the note](architecture.md#a-file-at-full-size), with the chat of the note beside it, or have its own page beside a chat. The chat stays the same one, and the file only adds to the message what the owner looks at:

- **`open`** has the ID of the file, the page of a PDF, and in `selected` what is picked, up to 4 KiB: a cell as its row and column, a range of a sheet such as `Trip!A4:E9`, or the IDs of the shapes. The provider gets the path and the link of the file with it, but not what is in the file: the model reads that with `read_asset` or `read_canvas`, from the open page on. A file that is gone by then is left out.
- **What is meant.** While a file is open, "this" is the file, and a selection in the note below it doesn't go along.
- **Changes** come back as `edit_file` and `edit_canvas`, as without an open file. The browser makes them in the open editor as one step to undo (`edit` of [fullView.ts](../web/src/editor/parts/fullView.ts)), and then saves them.
- **A message that waits** keeps the file that was open when it was written. **Send now** can't add it to an answer about another file.

### What a message points at

Words, pictures, framed details, cells and shapes are all `passages` of a message, on the page and in files. The app calls them parts. Each has a label in the prompt: `@quote:1` for what is read, and `@image:1` for what is seen, which has `"image": true`. Both kinds have numbers of their own, and a number means the same thing in the whole chat. [parts.ts](../web/src/assistant/message/parts.ts) gives them. A part goes along also when its label is not in the text. Answers use the same labels, and the app makes links of them. Until December 2026 only words could be a part, as `@selection:1`. Old chats keep that, and the app shows it as `@quote 1`.

| Part | Fields besides `id` | The provider gets |
| --- | --- | --- |
| Words or cells of the note | `from`, `to`, `quote` | `passages` or `editable`, the only ones that limit what may change (not in a [comment](#comments)), and `wholePage` |
| Words of another note than the open one | `note`, `from`, `to`, `quote` | `parts` with the words, and the text of the note in `readOnly` |
| Words in a PDF or a text file | `file`, `quote`, and `page` or `place`, such as `line 5` | `parts` with the words, and the text of the file in `readOnly` |
| A cell of a CSV table | `file`, `quote`, and `place`, such as `row 2, column Height` | The same |
| A detail of a page or a picture | `file`, `image`, `frame` in percent from the top left corner, and the `page` of a PDF | The detail as a picture of its own, after the whole page or picture, and the text of a PDF |
| A whole picture | `file`, `image` | The picture |
| Cells of a sheet | `file`, `quote` with what they show, and `place` with their range | `parts`. The model reads the sheet with `read_asset` |
| Shapes of a canvas | `file`, `image`, `quote` with their words, and `place` with their IDs | `parts`. The model sees the canvas with `read_canvas` |

What a part means often depends on the rest of its file: the reason for a number on page 20 can be on page 2. So [parts.go](../internal/ai/parts.go) sends up to 100 KiB of text of all these files, and only up to 24 KiB around the parts of a longer one. `omissions` tells what is missing. A file that an earlier message of the chat already brought along is not sent again. A part whose file is gone by the time the message goes out keeps its words.

On the page, [partMarks.ts](../web/src/editor/parts/partMarks.ts) knows what is marked and what the mouse is on, for the chat and for each view. Only the other side lights up: the place on the page for the mouse in the chat, and one label or preview for the mouse on the page. A label shows the words only when [its place is out of view](../web/src/editor/parts/partPlaces.ts). Another kind of view draws the marks itself, with `partBox` from [partFrames.ts](../web/src/editor/parts/partFrames.ts), and gives `quote` and `shows` to its [page](architecture.md#a-file-at-full-size).

### Suggest emoji

`POST /api/ai/emoji` takes `{"query":"…"}`, nonblank, up to 200 characters and at most 4 KiB, and returns `{"emoji":["🧾","📊"]}`. The [cheap model](#helpers), or else the default chat model, receives only a fixed instruction and the query, with the lowest thinking level it offers (none, minimal or low) because the answer is short. Folio keeps up to 24 tokens that contain a symbol and no letters; the browser shows only those it knows as emoji. An unknown field or invalid query returns 400, no chat model 503 and a provider failure 502. The request shares the active AI slots with chat and images.

### Suggest the next words

`POST /api/ai/words` takes `{"title":"Trip","before":"Lisbon and Porto are","after":""}` and returns `{"words":" both on the coast."}`, or an empty text when nothing fits. The code is in [words.go](../internal/ai/words.go), and in the browser in [nextWords.ts](../web/src/editor/typing/nextWords.ts).

- **When.** The browser asks half a second after the last typed key, and only with the caret at the end of a line with words, outside of code, equations, tables and properties. Each key, a move of the caret and a lost focus cancel the request. After an error it asks nothing for a minute.
- **What is sent.** The title, up to 2,000 characters before the caret and 500 after it. Never the properties, the instructions or the memory. Folio keeps none of it.
- **The last word again.** Models are bad at saying whether their words need a space in front, or finish the last word. So the model repeats that word and goes on from it, and `wordsAfter` takes it off again. An answer without it, after a letter, could be either, and is dropped. So is one that has a word twice because the last one was cut off, such as "remem remember".
- **Fast.** The model has 8 seconds, no second try, and the lowest thinking level that it offers. When the provider doesn't say which levels there are, Folio asks for `none`, and without a level after a 400. It doesn't wait for more than one line of the answer.

An invalid request returns 400, no model for it 503 and a provider failure 502. The request shares the active AI slots with chat and images.

### Generate one image

`POST /api/ai/images` takes a JSON body of at most 12 MiB:

```json
{"prompt":"A watercolor lighthouse at sunrise","model":"gpt-image-2.5-flare"}
```

The prompt must be nonblank and free of NUL characters. Omit `model` or send an empty string to use the workspace default. An unknown model or field returns 400 before contacting the provider. The provider receives only the prompt and image model. The app uses this for page icons, which it keeps among [the owner's icons](tools.md#icons).

`GET /models` of OpenRouter leaves out the models that only make pictures. Folio also reads `/images/models`, and offers only these as image models. A provider without that list gives no hint, so the owner may choose any of its models.

Success is **200 with raw PNG or JPEG bytes** and the matching `Content-Type`, not JSON or a stream of events. Generation does not write a vault file or chat history. Save the result through the [normal attachment upload](api.md). Disconnecting cancels the request, but a provider may already have billed it. There is no retry or request ID deduplication. Images share the 16 active slots with chat. Images and emoji suggestions may each take three minutes. An oversized request returns 413, a full queue 429, disabled generation or shutdown 503, and a provider failure or invalid image 502. Errors use `{"error":"…"}`.

#### A picture for a note

`/generate` starts a run with `newPicture`, for example `{"format":"Make it a square picture.","from":5,"to":5,"before":"\n\n","after":"\n"}`. No chat model takes part in it and it belongs to no chat. The image model gets the `prompt` and the `format`. The link to the picture takes the place of the text from `from` to `to`, with `before` and `after` around it, so the browser decides how it fits into a list or between paragraphs. The last event has the link as its `reply`. The browser puts it where the box is by then, and [the server](#how-a-change-is-made) does it when the note was left. A run that failed is in the list with `newPicture`, and the app tells about it once.

#### Pictures in a chat

The chat model makes pictures with its tool `make_picture`: `{prompt, name, source?}`, where `source` is the ID or path of a picture to change. The image model gets the prompt and that picture, and nothing else of the chat. A source that is larger than the limits below, or a GIF or WebP, goes as a smaller JPEG. The tool is available in chats and comments (when not commenting on a picture) with an image model, at most four times for each message.

**The picture is saved at once**, as a new file in the attachment folder of the open note, of the chat's folder, or in `assets` at the root in a chat without one. It replaces nothing, the owner sees it while the assistant goes on, and a run that [goes on after a restart](#a-run-goes-on-by-itself) doesn't pay for it twice. Apart from [files from the web](#files-from-the-web) and [of MCP servers](#other-mcp-servers), a run saves nothing else before its end.

The answer lists it in its `activity` with the kind `picture` and `picture: {id, width, height}`. From that, the chat shows it below the answer. The [daily cleanup](sync.md#trash-and-daily-cleanup) keeps it as long as the chat is there.

#### What the provider needs

The provider must support `POST /images/generations` with `model` and `prompt`, returning one base64 image in `data[0].b64_json`. To change a picture, it must accept multipart `POST /images/edits` with `model`, `prompt` and one `image` file, and answer in the same way. The upload has a generic filename. If that path returns 404, as on OpenRouter, Folio sends the edit once more as JSON to `POST /images`, with the picture as a data URL in `input_references`. Folio never fetches returned URLs. The provider's JSON response is limited to 24 MiB, the decoded file to 16 MiB, and the image to 4,096 pixels per side and 8,388,608 pixels total. These limits are independent of the chat text budget and the vault upload limit.

### Transcribe a recording

`POST /api/ai/transcripts` takes a multipart form with one `file` of at most 25 MiB, the most that OpenAI and OpenRouter accept, and returns `{"text":"…"}`. The extension says what the file is: `mp3`, `m4a`, `aac`, `wav`, `ogg`, `flac` or `webm`. The text is empty when nobody speaks.

The provider must support multipart `POST /audio/transcriptions` with `model`, `response_format=json` and `file`, and answer with `text`. It gets a generic filename and no language, so it detects that by itself. Nothing is stored on the server. A file that is too large returns 413, another format or an incomplete upload 400, no voice model 503, a full queue 429 and a provider failure 502. A transcription uses one of the 16 active slots and may take three minutes. The body has 15 minutes to arrive, for weak connections.

`GET /models` of OpenRouter leaves out the models for speech. Folio also reads `/audio/transcriptions/models`, and offers only these as voice models. A provider without that list gives no hint, so the owner may choose any of its models. The default for OpenRouter is `voiceModels` in [voice.go](../internal/ai/voice.go).

Everything else is up to the browser, in [web/src/voice](../web/src/voice/):

- **Record:** [recorder.ts](../web/src/voice/recorder.ts) stores a chunk each second through [takes.ts](../web/src/voice/takes.ts). A take holds a Web Lock, so another tab or the next start takes over only what broke off.
- **Save:** [sound.ts](../web/src/voice/sound.ts) moves the sound into an M4A or Ogg file that has a length and can be searched, without encoding it again. Then it goes through the outbox like any attachment.
- **Send:** a recording longer than twelve minutes is cut at the quietest moment before each tenth minute. The words so far are stored after each piece, so nothing is paid for twice.
- **Place:** the recording first gets its mark in the note, a link that [dictated.ts](../web/src/vault/dictated.ts) describes, or a player when there is no voice model. [placing.ts](../web/src/voice/placing.ts) finds it again in the current text and only ever inserts: the words go in front of a mark and below a player. An open note gets an undoable transaction, another one goes through `editOther`. Words that no note has a place for stay on the device and are offered at the file.
- **Retry:** [voiceJobs.ts](../web/src/voice/voiceJobs.ts) goes on by itself after a lost connection, a 401 or a 429. Any other error waits for the owner, because each try costs money.
- **Chat and comments:** [dictation.ts](../web/src/voice/dictation.ts) uses the same recorder and cuts, but keeps the sound in memory and gives only the words to the field.

The mark keeps the recording alive: a file that no note mentions goes to the trash with the daily cleanup, and comes back when an undo mentions it again.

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
- For inline references in page chat use `passages` with one to sixteen objects like `{"id":1,"from":0,"to":5,"quote":"hello"}`. Each positive ID is unique within the turn and [its kind](#what-a-message-points-at), and matches a prompt token such as `@quote:1`. Offsets follow the same rules as `selection`. Use this field only without `selection` or `threadId`. One passage uses the ordinary selection window. Multiple passages share a 24 KiB quote budget and the provider receives each one with its token as the ID. Every edit must fit within one passage. A passage with `file` or `note` is [from a file or another note](#what-a-message-points-at) and limits no edit. While no note is open, a chat can have only those.
- `autoIds` offers files for on-demand reading, and can name [folders](#folders-in-a-message). `linkIds` shares metadata only. `contextIds` includes content in the first request for clients that explicitly request it. All three arrays are optional. Supply each ID only once. The provider receives `files` entries with `path`, `bytes`, `markdown`, `linkOnly`, an `image` embed for pictures, `onDemand: true` for on-demand reads, and the `hash` of those [whose content goes along](#once-in-a-chat).
- `servers` has the names of up to four [MCP servers](#other-mcp-servers) from `MCP_SERVERS` or **Settings → AI → MCP servers** that the message or the comment mentions. An unknown name gives 400. The model can open the others by itself.
- The provider can read files that are offered on demand, and any other file of the vault, with its tools. The contents of a file in `linkIds` stay hidden from it, also from its other tools: a search finds the file by the words in its path and never by its text or its tags, its tags and its links are not listed, and a copy of it stays hidden too.
- For page chat, omit `conversationId` to start a conversation named by `requestId`; reuse the conversation ID with a **new** request ID to continue. For inline runs, use `threadId` instead of `conversationId` and supply a selection matching the open thread's anchor after reanchoring. Save the message in the thread before you start the run: the endpoint doesn't do it. The reply comes with [the changes](#how-a-change-is-made).

### 2. Read the result

`GET /api/ai/runs/run-demo-1/events` returns `text/event-stream`. Each frame has JSON `data` without a named event type, and an ID: the name of this attempt, then a number that starts at 1 and goes up. Example edit stream:

```text
id: K3VQ7ZPA-1
data: {"done":true,"reply":"Capitalized the greeting.","edits":[{"from":0,"to":5,"expected":"hello","replacement":"Hello"}]}

```

Answers can emit `{"delta":"Hello"}` fragments. Progress is status text, not answer text. Text before it was no answer yet, so forget it, unless the event has `answered`: then Folio only finishes its work, such as checking the sources, and the answer stays on the screen. **Replace** accumulated deltas with the terminal `reply`. Empty `edits` may be omitted. A terminal failure looks like `{"done":true,"error":"AI run canceled."}`. Close the stream on `done`. Never apply provisional text. Many models say in a sentence what they do next and then call a tool, which would show for a fraction of a second. So the first 400 bytes of a step wait until more comes, the answer ends or 1.5 seconds are over. When a call begins before that, they never come (`longRemark` in [asking.go](../internal/ai/asking.go)). A client must validate scope, expected text and non-overlap, then apply against a matching snapshot or safely remap and recheck; use normal note writes.

A terminal event can also contain [workspace actions](api.md#git-ai-and-tools). Apply each action once and in their order. For page proposals, and for an inline answer that edits the text, report the outcome with `PUT /api/ai/runs/{id}/outcome` and a JSON body such as `{"outcome":"skipped"}`. Repeating the same outcome is safe. Take the changes with `POST /api/ai/runs/{id}/changes` first, and make them only when the answer says `taken`. If you can't make them after all, give them back with the same name and `"back":true`, and with `"begun":true` if some can be in the vault by then. Only the browser knows whether the editor accepted the result. History and subsequent model messages use neutral text until confirmation. Whoever has the changes of an inline answer also saves its reply in the thread, so take them for a reply without edits too.

### 3. Reconnect, stop or retry

- Reconnect the GET with `Last-Event-ID` set to the last processed ID. Omit it to replay from the start. Malformed or ahead-of-stream cursors give 400. Ignore `: keepalive` comments sent at 15-second intervals. Disable proxy buffering. A disconnect alone does not cancel a run.
- A server that started again answers an older ID with `{"restarted":true}` and all events from the start. Forget the text so far.
- `?watching` follows a run without taking its changes: the server doesn't wait for such a browser.
- **Several runs in one stream.** A browser has only six connections to a server without HTTP/2, so Folio's own page follows all of its runs with `GET /api/ai/events?run=ID&watch=ID`, where `watch` is like `?watching`. The events of a run have its ID as their `event` name. After a comma comes the last event that the browser has, as in `run=run-demo-1,K3VQ7ZPA-4`, and `Last-Event-ID` counts for nothing. `{"gone":true}` stands for the 404 of a single run. [runStreams.ts](../web/src/api/runStreams.ts) opens another connection when a run is added, and closes the old one only then, so that the server always sees somebody who can take the changes.
- The browser connects again for as long as it takes. When the run is no longer in `GET /api/ai/runs` and has no events, it ended meanwhile, and the browser syncs and loads the chat. It also asks for the changes until the server says whether it may make them. It does not automatically repeat the POST after the run started. **Stop** aborts locally and attempts `DELETE /api/ai/runs/{id}` with a four-second client timeout. Closing the page or opening another note only stops listening. The server returns 204 for a known run, including an already finished one, or 404 if absent. Changes that nobody has saved by then are given up. Cancellation cannot retract already sent data or reverse completed edits. If cancellation is unconfirmed, check history before sending again.
- For an uncertain POST, retry with the same ID and **byte-identical body** while cached. Even whitespace or field order changes the body digest. A matching retry returns the same ID; different bytes give 409. The process holds at most 32 runs, evicts oldest completed entries as needed and expires results five minutes after completion. Successful IDs, including inline IDs, remain in SQLite after cache expiry, restart and chat deletion; reuse after eviction yields 409, not a regenerated result. The error of a failed run stays until seven days after its start, or until a browser showed it and sent a DELETE. For a deliberate retry, use a new ID after checking the prior outcome.
- At most 16 runs or image requests execute concurrently per service; the browser allows one pending submission at the end of each [version](#versions-of-a-message) of a chat, and one in each comment. A run has [no deadline](#long-work), a scheduled task two hours and an image request three minutes. The deadline of a run stands still while it waits for the owner, and a run with an open [question](#questions-to-the-owner) doesn't count. A provider call that failed for a reason that can pass is [tried again](#long-work).

### A run goes on by itself

A run doesn't need the browser that started it, and it survives a restart of the server. The [messages that wait](#messages-that-wait) for its answer go out without a browser, too. [ai/journal.go](../internal/ai/journal.go) saves the request when the run starts, and each step as soon as it is done: what the model said, and what its calls returned. After a restart, the run goes through the saved steps again without asking the provider or the web, and continues with the next one. Only the step that was interrupted is asked again. A step is saved before its end, too: after each call that costs money or goes to another server. The rows go away in the transaction that saves the turn.

- A run that stopped the server three times fails instead of trying again. A server that is stopped or updated in the ordinary way doesn't count.
- When the notes that it changed are different after the restart, it fails. **Continue** starts it again from the beginning.
- A call to an [MCP server](#other-mcp-servers) that may change something is never repeated when nobody knows whether it went through. The model is told so. A question that was open is asked again, because nothing was sent yet.
- A picture or canvas that did not work is not tried again. It could work this time, and the steps after it would not fit.

This is on purpose not a workflow engine such as Temporal: that needs a server and a database of its own, and Folio is one process with one volume.

`GET /api/ai/runs` lists what runs and what failed, on every device. The browser follows the runs of the open note or chat from there after a reload.

#### Notifications

When a run ends, or waits for the owner, a notification goes to the devices that want them. [ai/notices.go](../internal/ai/notices.go) decides and writes it, and [server/push.go](../internal/server/push.go) sends it as [Web Push](https://web.dev/articles/push-notifications-overview).

- **Only when nobody sees it.** A page that shows the end of a run, or a question, sends `PUT /api/ai/runs/{id}/seen` at once if it is visible and somebody touched it in the last two minutes: [ownerIsHere.ts](../web/src/lib/ownerIsHere.ts). The server waits five seconds for that.
- **One for all.** While a [message waits](#messages-that-wait), nothing is sent. The notification comes after the last answer, also when a browser sent the message. In the browser, a newer one takes the place of the last one for the same chat.
- **What went wrong** is in it too: a run that can't go on after a restart, or changes that could not be saved.
- **None** after **Stop**, and none for scheduled tasks.
- **The address** is `/n/{id}#chat-{conversation}`, `/n/{id}#comment-{thread}`, `/chat/{id}?folder={folderId}` or `/chat/{id}`. When Folio is open, [notifications.js](../web/public/notifications.js) sends it to that page instead of loading it again, because that could lose what is being written.
- **Devices** belong to a session, so none gets anything after its sign-out. The server also forgets a device when its push service answers 404 or 410.

`notifications.js` is part of the service worker, which only the built app has. To try it, use the built app in the Android emulator: the push service of Google works there without an account. That of Apple doesn't work in the simulator.

**Some things still need an open page:** drawing on a canvas or on a picture, the question before an MCP tool may change something, and **Paint** in the search for icons, where the owner looks at the picture before a note gets it. An icon that the assistant sets doesn't need one.

### Page chat

`GET /api/files/{id}/chat?limit=20&offset=0` returns an array of whole conversations, newest activity first, messages in turn order. Omit `limit` for all conversations; explicit limits are 1–200 and `offset` is a nonnegative conversation count. Example following the run above:

```json
[{"id":"chat-demo","messages":[
  {"id":"run-demo-1-user","author":"user","text":"Capitalize the greeting.","at":"2026-01-01T00:00:00Z"},
  {"id":"run-demo-1-ai","author":"ai","text":"Capitalized the greeting.","at":"2026-01-01T00:00:01Z"}
]}]
```

An answer has `activity` when it looked something up or changed something: `{kind, text, query?, url?, path?, note?, server?, code?, picture?, changes?}[]`, where `kind` is `search`, `web`, `read`, `write`, `server`, `picture`, `helper`, `plan`, `question` or `code` and `text` starts the line that the owner reads. A run sends each one as `{"did":{…}}` when it is done, and all of them with the last event. It has a `summary` when the chat was compacted up to there. It is what the model gets in place of these messages. A run that compacts its chat sends an event with `{"compacted":{"messageId":"run-demo-1-ai","summary":"…"}}`.

#### Chats without a note

A chat can stand for itself. Then `document_id` of its turns in `ai_turns` is empty, and everything else is the same: runs, versions, summaries, queue. [ai/chats.go](../internal/ai/chats.go) has the list of all chats and their names.

- **To start a run,** leave out `documentId`. Without a note [beside the chat](#a-chat-beside-the-notes), leave out `baseRevision`, `text`, `hash` and everything that points into a text as well. The model doesn't know which note was open before.
- **Changes** are workspace actions while no note is open, because there is no text that the run belongs to. When an action edits a note that the owner opened meanwhile, [workspace.ts](../web/src/assistant/run/workspace.ts) puts it through the editor, so that it can be undone and meets what the owner typed meanwhile. The server saves everything itself when no browser takes the changes.
- **The name** of every new chat (note, folder, or standalone) comes from a second, small request with only the first message, which runs beside the answer (`untitled` and `entitle` in [chats.go](../internal/ai/chats.go)). When it fails, the chat is called like the start of the message. The names are in `ai_chats`, also when the owner renames one. A name goes with the last turn of its chat.
- **The page** is `/chat/{id}`. That of a chat with a note is `/chat/{id}?note={documentId}`, and that of a folder chat is `/chat/{id}?folder={folderId}`. The browser chooses the ID, so a chat has its address before the first message. [ownChat.ts](../web/src/assistant/state/ownChat.ts) makes the key under which the browser keeps the draft and the queue, like it does for a note.

#### Chats in a folder

A chat can belong to a folder instead of a note. Then `document_id` of its turns in `ai_turns` holds the folder's stable `vault.Entry` ID (`KindFolder`). Renaming or moving the folder keeps its chats attached; trashing hides them; permanently clearing trash removes them through the `vault_purged` trigger.

- **To start a run,** pass the folder's ID as `documentId`. Without a note [beside the chat](#a-chat-beside-the-notes), leave out `baseRevision`, `text`, `hash` and page offsets, just like a chat without a note. Inline comments (`threadId`) and `newPicture` are rejected for folders.
- **What the model gets:** [folder.go](../internal/ai/folder.go) adds `folder` (its path) and `aboutFolder` on every turn, sends the [project notes](#project-notes) of the folder and all ancestors (never as `editable`), and sends `folderEntries: {path, description?}[]` (up to 80 files / 8 KiB, with `folderEntriesMore` when truncated) [once in a chat](#once-in-a-chat), refreshing only when files in the folder change.
- **Default placement:** `tools.Call.Home` receives the folder path, so `make_picture`, `download`, `save_file` and chat uploads default to `<folder>/assets/` (or `<folder>/` for saved web pages and Markdown uploads) when no note is open.
- **History, listing and naming:** `GET /api/files/{id}/chat` accepts live folders (while `chat/edits` and `chat/activity` remain note-only). `GET /api/ai/chats` sets `folder: true` on folder chats and filters them with `kind=folder`. Like note and standalone chats, folder chats are auto-named from their first message (`untitled` in [chats.go](../internal/ai/chats.go)).

#### A chat beside the notes

A chat can stay at the right while the owner opens one note after the other, whether it belongs to a note, a folder, or no note. So a request names two items:

| Field | Means | Without it |
| --- | --- | --- |
| `documentId` | The note or folder that the chat belongs to. The history, the draft and the queue are found under it | The chat has no note or folder |
| `pageId` | The note that the message is about, because it is open | It is about the note of the chat, if `documentId` is a note |

- **`baseRevision`, `text`, `hash` and all offsets** are of the note in `pageId`, or else of the note in `documentId` (empty for standalone or folder chats without `pageId`). `noteID()` in [work.go](../internal/ai/work.go) gives the right one. The model gets this note as `document`, so “this note” means the open one, and the edits of an answer belong to it.
- **The message keeps its note,** also in the history and while it waits. What was sent while one note was open is not about another one that opened later, and trying it again asks about the same note. A message about another note than the answer that is under way can't be added to it with **Send now**.
- **A passage in a third note** has its ID in `note`. It goes along like [a passage of a file](#what-a-message-points-at), and limits no edit.
- **Who makes the changes:** any page that shows the chat or the note. When the note was closed, [workspace.ts](../web/src/assistant/run/workspace.ts) changes it without an editor, and keeps the step for undo until the note opens.
- **In the app,** `Book` in [book.ts](../web/src/assistant/run/book.ts) keeps every chat under where it belongs. [useOwnChat.ts](../web/src/chats/useOwnChat.ts) knows which chat has the whole page or stays at the right, and [useChatNotes.ts](../web/src/chats/useChatNotes.ts) which notes were opened from it. Where a chat shows, and how it gets from one place to another, is in [useChatPlacement.ts](../web/src/app/useChatPlacement.ts): only a chat on its own page, in the right panel, or in the small-screen sheet stays beside opened notes; a floating bottom chat simply opens linked notes without moving to the right.

The owner renames and deletes chats. The assistant has no tool for that. It finds and reads other chats with `search_chats`, in [ai/recall.go](../internal/ai/recall.go), and also what [a summary](#compaction) stands for in its own.

#### Folders in a message

The owner names a folder as `@Trips/Norway/`. The slash at the end tells it from a file, a server and the start of a longer path, and `nameFor` in [context.ts](../web/src/assistant/message/context.ts) writes it. While the cursor is right behind the slash, it is no label yet, and the list goes on with what is in the folder.

- **In a request,** its ID is in `autoIds` and counts as one of the files. In `linkIds` and `contextIds`, a folder returns `400`.
- **The model** gets the paths as `folders`, with `aboutFolders` beside them, which says that new things belong there. `files` doesn't have them.
- **The [project notes](#project-notes)** of the folder go along, also when a note is open. Those of the note come last and count more.
- **In the list behind the `@`,** a folder comes after the notes and files whose name fits as well.

#### Other chats in a message

**A message can point at another chat.** Its text then has a link with an `@` and the name that the chat had, `@[Slow films](/chat/ID)` or `@[Slow films](/n/NOTE#chat-ID)`. So it needs no field of its own in drafts, requests and the history, and still leads to the right chat after a rename. [links.ts](../web/src/chats/links.ts) writes and reads it, and the field, sent messages and answers show it as a label.

- **The model** gets `aboutChats` beside such an instruction, which tells it to read the chat with `search_chats`. In the instructions, it would cost something in every chat. The text of the chat doesn't go along: it can be long, and often a part is enough.
- **A chat that is at work** ends with the message that has no answer yet, and says so.
- **In the list behind the `@`,** a file wins over a chat whose name fits as well (`closestFirst` in [promptChoices.ts](../web/src/assistant/field/promptChoices.ts)). A comment doesn't offer chats.

#### Versions of a message

The owner can change a sent message or ask for another answer to it. Both are a new turn that follows the same answer as the old one, so a conversation is a tree, and a chat shows one path through it.

- **In a request,** `after` is the request ID of the turn that the message follows. It is empty for another version of the first message. Without it, the message follows the last turn. An unknown one returns `409`. The server keeps with the run what it follows (`parent` in `ai_runs`), because another version can get its answer first, and `GET /api/ai/runs` always has it.
- **In the history,** a user message has `after` with the ID of an answer when it doesn't follow the message before it in the list, and an empty one for another version of the first message. All versions are in the list, in the order in which they got their answers.
- **For the model,** [ai/history.go](../internal/ai/history.go) walks up from there, so it never reads another version.

The browser starts with the newest version. [versions.ts](../web/src/assistant/state/versions.ts) finds the path and the arrows. Which version shows is not stored.

**Several versions can be at work.** `running` in [pageState.ts](../web/src/assistant/state/pageState.ts) has every message of a note that is on its way. In the tree, such a message is a turn whose answer has its ID already, so it has arrows from the start, and another message can wait for it.

- **What shows stays.** When an answer comes, or another device asks something, the owner still sees the version that they looked at (`ends`). Only what they send themselves brings its version to the front.
- **A failed message** stays as a version when there are others. What is sent after it takes its text along, as another version. Alone, it goes back into the field. The server gives up a failed run only for the next one after the same answer.
- **Changes** of several answers are made one after the other (`inTurn` in [book.ts](../web/src/assistant/run/book.ts)), because they can be about the same files.

`GET /api/files/{id}/chat/edits` returns what answers to comments changed in the text of the note, by the ID of the answer:

```json
{"run-demo-1-ai":[{"from":0,"to":5,"expected":"hello","replacement":"Hello"}]}
```

Only edits with the outcome `applied` or `partial` are there. The offsets are those of the text that the run got. The new size of a block is no edit of the text.

An answer in a chat has its changes in its `activity`, for the open note and every other note or text file. The first line about a change of the text has `changes`, a list of passages in whole lines:

```json
{"kind":"write","text":"Edited","path":"Page.md","changes":[{"before":"hello world","after":"Hello world"}]}
```

They come with the last event of a run, and are in the history once the outcome is `applied` or `partial`. An answer keeps at most 512 KiB of them. A file that doesn't fit has no `changes`, and can be compared in its version history. [compare.ts](../web/src/assistant/answer/compare.ts) finds the words to mark.

Both require a live note (404 otherwise).

#### Adding to a message

The owner can write on while the assistant works. Such messages wait in the browser, with the drafts of the note, and go out as one message after the answer. **Send now** gives one to the run instead, with `POST /api/ai/runs/{id}/messages`:

- The run reads it before its next call to the model. When the model was already done, the run goes on, and its reply has both answers.
- Every browser that follows the run gets `{"message":{"prompt":"…","added":["…"]}}`: the whole message so far, and the IDs of everything that was added. The parts are joined by an empty line. History has one question and one answer.
- The answer keeps the limits of its first message. So a message that points to a passage, or that mentions an MCP server which the first one doesn't mention, can't be added, and waits for the answer.
- Additions are stored with the run in `ai_added`, so a run that starts again after a restart has them.

#### Messages that wait

A waiting message has its request ID from the start, and the joined one has the ID of the first. `joined` has the IDs of all of them, and is also there for a single one. When a browser opens again and the server knows an ID, that message doesn't go out twice.

The browser sends the joined message when the answer is there. For the case that Folio is closed by then, it keeps a copy on the server, in `ai_next`:

- **The copy.** [handover.ts](../web/src/assistant/run/handover.ts) sends `PUT /api/ai/runs/{id}/next` whenever something changes in the messages that wait, and `DELETE` when none is left. The body is a run request with `joined` and without `text`, `hash` and `baseRevision`.
- **Who sends it.** [ai/next.go](../internal/ai/next.go) starts it after the changes of the answer are saved. When a browser followed that answer, the server waits 15 seconds first. After a restart, it starts what was left.
- **The note** that the message is about is read at that moment. A quoted passage has to be where it was, or exactly once somewhere else.
- **Nothing goes out** after an answer that failed or was stopped, when its changes could not be saved, when the passage is gone, or when the chat went on with another message after the same answer. The message still waits in the browser.
- **Both at once.** A browser that was asleep sends the message too. The answer to its `POST` then has `sent`, the IDs of the messages that the server took. The browser only watches that run, and what is not in the list goes on waiting.

- **Each version of a chat has its own.** A message has the ID of the answer that it goes `after`, and waits only for that one, also when the owner looks at another chat or version by then (`waitsFor` in [pageState.ts](../web/src/assistant/state/pageState.ts)). Deleting a chat drops what waits in it.

A message is `held` after a reload, and after an answer that failed or was stopped. It then waits until the owner sends something there, or until an answer that is still on its way is there.

### Failure handling

HTTP failures use `{"error":"…"}`. Once the event stream is open, inspect its terminal error even when HTTP status is 200.

| Symptom | Action |
| --- | --- |
| 400 invalid scope, attachment or budget; 413 oversized body | Check the ID list, encoded body, prompt and file types. Remove attachments or select less text. Selecting less reduces provider work, **not** the full snapshot sent to Folio. |
| 409 snapshot or selection mismatch | Sync, reread the current text and thread, select again and recompute the hash. For ID conflicts, check history and replay rules instead. |
| 404 stream missing | Check page history or the saved thread; do not assume failure or regenerate automatically. |
| 429 busy; 503 unconfigured or shutting down | Stop or await active work, check server settings and reconnect when ready. |
| 500 or terminal history error | Check SQLite availability and storage. A generated reply can be withheld if recording success fails. |
| Provider HTTP error, incomplete response, timeout or output budget | Check root, credentials, model, stream termination and vision compatibility. Reduce scope or output, then let the run [go on](#long-work). A provider HTTP status is reported in the run error, not forwarded as the POST status. |
| Invalid or ambiguous edit | No partial changes are delivered. Select a shorter, distinctive passage and ask for a local change. |

## Provider wire format and extension point

The adapter routes each provider (configured via `AI_BASE_URL`, `AI_PROVIDERS` or **Settings → AI → Providers**, with models qualified as `<providerID>::<modelID>` when added via those multi-provider paths) through `bifrost/core`'s unified client in [bifrost_hub.go](../internal/ai/bifrost_hub.go): OpenAI-compatible/OpenRouter (`POST {provider}/chat/completions`), native Anthropic (`POST {provider}/v1/messages`), or native Google Gemini (`POST {provider}/models/{model}:streamGenerateContent?alt=sse`). Outbound HTTP runs through [bifrost_bridge.go](../internal/ai/bifrost_bridge.go) onto Folio's hardened `net/http` transport with `secrets.SafeDialer`, no redirects, canonical sorted JSON serialization, and bounded reads. Requests include `model`, `stream: true`, `tools`, a system policy, the earlier turns of the chat and scoped user content. The policy has the basics of the [guide](tools.md#the-guide) and the topics that the chat has loaded. `tools` can grow during a run, when the model loads a topic that brings some along. An explicit thinking level is forwarded as `reasoning_effort` (or mapped to native thinking configuration) on every call. After a tool call, the next request returns the `reasoning_content`, `reasoning_details` and `extra_content` that the provider sent with it (keeping Gemini thought signatures outside Folio's short tool call IDs and replaying them on the next turn), up to 64 MiB per run, because some models continue only with their own reasoning. Folio does not show or store them. Images use `image_url` data URLs (never remote URLs on Gemini). OpenAI-compatible endpoints must support Chat Completions function tools, via streaming deltas or JSON responses.

Direct HTTP requests that Bifrost does not implement natively (OpenRouter image generation/editing, OpenAI `/images/edits` with `/images` fallback, OpenRouter supplemental model catalogs, and provider-native web search) go through `send` in [request.go](../internal/ai/request.go), which shares error classification (`statusError` with `Retry-After`, `errTooLong`, and rejected optional fields) with `classifyError` in [bifrost_hub.go](../internal/ai/bifrost_hub.go).

All protocols stream through `consumeBifrostStream` in [bifrost_hub.go](../internal/ai/bifrost_hub.go) and [bifrost_bridge.go](../internal/ai/bifrost_bridge.go), enforcing silence (`15m`), keepalive-only (`1h`), post-finish trailing-usage (`3s`) and byte limits ([stream.go](../internal/ai/stream.go)), normalizing non-SSE JSON responses into SSE frames, and filling the `assembly` of [assembly.go](../internal/ai/assembly.go). Its `take` has the rules for a part of an answer and for the reason of its end, which `nativeFinish` translates into the words of OpenAI.

A plain reply is Markdown, never an edit. Discussion and document contents are untrusted data. To change something the provider calls a tool, with JSON **arguments**. For example, `patch_note`:

```json
{"id":"Welcome.md","edits":[{"expectedText":"hello","replacement":"Hello"}],"finalReply":"Capitalized the greeting."}
```

The edits of a call are made together or not at all. Each needs an exact excerpt that is there once, or `from` for the first place at or after an offset. Only the form of its accents and the line breaks of Windows [can differ](tools.md#paths-and-quotes). In a selection, text outside of it can't be changed. `finalReply` belongs to the last change: it is the answer to the owner, shortened to 4,096 bytes, and ends the turn. Without it the provider gets the results and is asked again. The same happens while a step of [the plan](#the-plan) is still open: the change is made, and the result tells the model with `openStep` that its answer was not sent. That step is often the report that the owner asked for.

### Tools

The assistant has [the tools of MCP agents](../docs/agents/tools.md), without `expectedRevision` and `idempotencyKey`, and with shorter results. [Tools for AI](tools.md) explains what differs and why. `web_search` returns up to ten results a page when [something can search](#web-search).

`open_url` returns the final URL and up to 16 KiB of text at a time, from the first 4 MiB of the response, with `nextOffset` to read on. [page.go](../internal/tools/page.go) takes the `main` part of an HTML page, drops menus and what else is around the text, and [internal/markup](../internal/markup/) turns the rest into Markdown with [html-to-markdown](https://github.com/JohannesKaufmann/html-to-markdown), as it does for e-books and notebooks. Links and pictures keep their full addresses, so the model can follow a link or put a picture into a note. Pictures reach the model like those of `read_asset`.

Nothing is written while the run works, apart from [new pictures](#pictures-in-a-chat), [files from the web](#files-from-the-web) and [those of MCP servers](#other-mcp-servers). The server keeps the changes, and later calls see the vault as if they were made. The last event has all of them, for the browser to check and to make, and `ai_unsaved` has them for the server.

A call with a mistake, such as an unknown path, text that is not there or a name that is taken, returns `{"code":"…","message":"…"}`, so the model can correct itself in the same run. The run ends when the server has a fault or a budget is used up, except the one for [what the model reads](#long-notes). Then nothing is changed.

### Search

`grep` in [grep.go](../internal/tools/grep.go) takes a pattern and the flags of ripgrep, because models know them well. It is no command: nothing runs outside of Folio. [shlex](https://github.com/google/shlex) and [pflag](https://github.com/spf13/pflag) read the flags, [doublestar](https://github.com/bmatcuk/doublestar) the globs, and [regexp2](https://github.com/dlclark/regexp2) is the engine for every pattern. It knows lookaround, but it can take forever for a bad pattern, so one match has 2 seconds and a call 20. Then the answer is `too_slow`, or `incomplete` with what was found.

Only the lines that match go to the provider, up to 50 matches at a time. A paragraph is one line and can be long, so of a long line only the words around each match come. Lines are compared in [the NFC form](sync.md#names-and-texts-in-another-unicode-form). Files over 32 MiB are left out.

### Search by meaning

With a model for semantic search, the server embeds the text of all notes and indexed documents, and `search` with `semantic` and `GET /api/search/semantic` compare the query with that. [semantic_index.go](../internal/ai/semantic_index.go) has the index. The files beside it list and cut the texts (`semantic_files.go`, `semantic_chunks.go`), embed what changed (`semantic_pass.go`), and answer a search (`semantic_query.go`). Vector encoding and dot-product helpers live in `provider_embed.go`, while embedding calls go through Bifrost's `EmbeddingRequest` in `bifrost_hub.go`.

- **Storage.** `ai_search_embeddings` in `state/app.sqlite` has a vector for each chunk of a file, by model. All of it can be made again. A trigger deletes the vectors of a file that is purged for good.
- **What is sent.** Notes are cut at their headings, documents at their pages, into chunks of up to 1,400 characters, each with the title. Each file has a version in `content_hash`, which changes with its text, its title and the rules for cutting it (`chunkRules`), and each chunk has the hash of what was sent of it. So a renamed note is noticed, and of a changed file only the changed chunks are sent. What an earlier version of Folio stored has no hashes of chunks. It is taken over as long as the file is the same.
- **When.** One goroutine does all of it, after each change in the vault. A note waits until nobody has changed it for 30 seconds, or 5 minutes at most.
- **How.** One synchronous embedding request packs chunks across multiple files (up to 64 chunks / 80,000 runes remotely, or 8 chunks / 12,000 runes for local providers). A file counts once all its parts have a vector. Until then those that are there are kept behind its last version (`keepParts`), so that an error or a restart costs nothing twice.
- **A text that the model refuses** is stored without a vector, so that it is not sent again, and the rest of its file is used.
- **Which model answers.** A model answers the searches once its index was complete, which `ai_search_models` remembers. Until then, the one before goes on, also after a restart (`semantic_active`). **Re-index** empties `content_hash`, and the vectors stay in use until each file has its new ones.
- **What it costs** is estimated before it begins, from the number of letters and the price of the model.
- **Errors.** After one that can pass, the next try is a minute later, then after twice as long, up to 30 minutes, whatever changes meanwhile (`passWhenDue`). After any other, only the owner, another change or a changed connection starts the next one.
- **Paused.** `semantic_paused` in `ai_search_settings` keeps it stopped after **Cancel** or **Clear**, also after a restart.

### Copies of web pages

A page that was opened is kept in memory, 32 MiB for all of Folio, the oldest go first. A chat gets the copies made since it began, for at most 24 hours, and a scheduled task those since its start. `Since` of a `Call` says that. So `open_url`, `grep` and `download` load an address once, also hours later in the same chat, and another chat gets the page as it is then. For agents over MCP, a copy is good for 15 minutes. `fresh` loads the page again. After a restart of the server, all copies are gone and pages load again.

### Videos

For any address of a YouTube video, `open_url`, `grep` and `download` work with its captions. [youtube.go](../internal/tools/youtube.go) gets them from the interface of YouTube's own apps, `youtubei/v1/player`, with the name and version of such an app, no key and no account. The official interface gives captions only to the owner of a video, and a page of YouTube doesn't have them.

- **It is not documented** and refuses old versions of the apps. When reading a video fails, take newer versions for `youTubeApps` from [yt-dlp](https://github.com/yt-dlp/yt-dlp). yt-dlp itself would do more, but it is a program in Python that has to be updated apart from Folio.
- **The language** is the one that is spoken, from people if there is one, or else from the machine. `&lang=de` behind the address asks for another one. The text names those that there are.
- **The text** has the title, the description and the captions, with a time such as `[2:19]` at least every ten seconds. Quotes are compared without the times.
- **All addresses of a video** count as the same page, also those of a moment in it.
- **To save it**, a path that ends in `.srt` or `.vtt` gives a file with the captions as they are, and everything else a note.

### Files from the web

`download` in [download.go](../internal/tools/download.go) saves what is at an address as a new file, with the limits of [web access](security.md), up to 64 MiB or `UPLOAD_LIMIT_MIB` if that is less. The content decides what it is, not the type that the site names, because many send subtitles as `application/octet-stream`:

- **Pictures, sounds and PDFs** stay as they are. A wrong ending is corrected.
- **Text** is saved in UTF-8. Old files don't say what they are written in, so [chardet](https://github.com/gogs/chardet) guesses. HTML and SVG can have scripts and are not saved as such.
- **A web page** becomes a note with the text that `open_url` returns, and with `source`, `published` and `saved` as properties. When the address or `path` has the ending of a file but a page comes, the model hears that it is a page.

**Where it goes:** to the attachments of the note in `note`, of the open note, or of the chat's folder, and a page beside that note or into that folder. This also holds for a `path` that is only a name, such as `Alien.srt`, except for a page. A `path` with a folder is for a place that the owner wants. An agent has no open note, so for a file that a note shows, it gives `note`.

Archives, programs and videos are refused, and so are notes in `Skills/` and `Automations/` (see [security](security.md)): the assistant reads a skill from the web and writes its own version with `create_note`. The same holds for files out of a ZIP. A file with the same content is used again, unless the model gave a `path`. The file is there at once, so the model can search it with `grep` in the same run. The journal has the result, so a run that goes on after a restart loads nothing twice. The `activity` of the answer has the ID of the file in `saved`, and the [daily cleanup](sync.md#trash-and-daily-cleanup) keeps it as long as the chat is there. Chats and comments can download; scheduled tasks and helpers cannot.

### PDFs

Every PDF reaches the model as text, whether the owner attached it or a tool opened it. [internal/pdf](../internal/pdf/pdf.go) gets the text of each page with PDFium, and [pdf.go](../internal/tools/pdf.go) puts `[Page N]` before it. The file itself is never sent: not every provider takes one, it costs several times as many tokens, it can't be read in parts, and Folio could not check what the model quotes. A part has 32 KiB, because each further part makes the model read the whole conversation again.

What is no text, such as a figure or a scan, the model asks for with `show`. It gets up to four pages as pictures. With `find` it searches the whole file for words, and gets the pages and lines that have them.

PDFium runs as WebAssembly in [wazero](https://wazero.io), without CGO. Each file gets a sandbox of its own, one file at a time, which takes 40 ms to start and about 10 ms for a page. To make machine code of PDFium takes a second and 300 MB, so that is kept in `cache/pdf`. A new version of the library starts over. The texts of the latest files stay in memory, by their content.

### ZIP files

For the tools that read, a ZIP is like a folder: `assets/Export.zip/Day 1/map.png` is a file in it. [zip.go](../internal/tools/zip.go) finds such paths for `list`, `read`, `read_asset`, `grep` and `duplicate_file`, on both sides. Every other tool answers with `in_zip`. A new tool that reads files gets one with `unzipped` of the `Call`.

**The model decides what becomes of an archive.** Folio knows nothing about the exports of single apps: which files matter, where they go and what they are called is a matter of the request. `duplicate_file` copies one file as it is. For a note, the answer has `linksIntoZip`, so that the model can correct these links without reading the whole text again.

- **What a model has to know** about archives comes as `about` with the list of the files, when it looks into one. So it costs nothing in all other requests.
- **An attachment that comes out is saved at once**, as with `download`, because no browser can get it out of the ZIP. `Outside` of the change says so. A note is a change like any other.
- **A new note** can't be a project note and can't have `instructions`, just as one from the web. An archive can be from anybody.
- **Limits.** One file is unpacked into the memory, up to the limit for uploads. The size that a ZIP names isn't trusted.

### Research

How to find, read and judge papers, and how to check a draft claim by claim against its sources, is the topic `research` of the [guide](tools.md#the-guide). It is there for agents too. Folio itself checks two things: whether [quoted words are in the source](#sources), and references. Models write a DOI from memory now and then, and it often belongs to another paper. So [references.go](../internal/ai/references.go) notes every DOI and arXiv number that a run got to see. When a change brings another one into a note, its result asks the model to look the paper up by its title, once for each. Such numbers are taken out of the reports of helpers.

### The plan

`update_plan` in [plan.go](../internal/ai/plan.go) shows the owner the steps of long work. The model sends the whole list each time. The names are those of coding agents, which many models were trained with. The plan is the first entry of `activity`, with `steps`, and a newer one takes its place, so it is there again after a restart and in every browser. The answer completes the step in progress, and a `finalReply` ends the turn only when no other step is open. Only a chat has a plan: nobody watches a scheduled task, and a comment has no room.

### Questions to the owner

`ask_owner` in [question.go](../internal/ai/question.go) asks in the middle of a run and returns the answer to the model. A question has `choices` (radio buttons, checkboxes with `several`, optional inline `other` input, or Markdown preview cards with `view`), `fields` (1 to 6 structured `radio`, `checkbox`, `text`, or `textarea` controls in one form), or one `view` in HTML in which the owner sets the answer. Only a chat has it, for the same reason as the plan. When to ask is in `chatPolicy` of [policy.go](../internal/ai/policy.go): a model that only has the tool decides everything by itself.

The run sends `{"question":{"id":"…","question":"…","choices":[…]}}` (or `"fields":[…]` / `"view":"…"`) and waits for `PUT /api/ai/runs/{id}/questions/{question}`:

| Body | The owner |
| --- | --- |
| `{"chosen":["…"]}` | Took one of the choices, or more with `several` (plus optional `"words"` when `several` and `other` are both set) |
| `{"fields":{"id":{"chosen":["…"],"value":"…"}}}` | Filled in a structured `fields` form |
| `{"set":"…"}` | Set this in the view |
| `{"words":"…"}` | Wrote an answer in the field of the chat, or in an inline **Other…** input |
| `{"decide":true}` | Leaves it to the model |

- **No limit of time.** The run keeps waiting with the app closed and after a restart, which doesn't ask the model again. A waiting run takes none of the 16 places, and restarts meanwhile don't count as attempts.
- **The journal** saves the question before it shows, and the answer before the model gets it.
- **Other calls** of the same step run in their order, so what comes after the question waits too. A `finalReply` beside a question doesn't end the turn.
- **Afterwards** the question is an entry of `activity` with the kind `question`, the answer in `note`, and the seconds in `waited`. The chat shows it above the answer, and takes these seconds off the time of the work.
- **The list of chats** has `asks` for a chat that waits.
- **The view** runs in the frame of a [widget](security.md#untrusted-documents-and-integrations), with `folio.setAnswer(text)` as its only function. `answerView` in [htmlPreview.ts](../web/src/editor/media/htmlPreview.ts) makes it.

### Papers

`search_papers` in [papers.go](../internal/tools/papers.go) asks [OpenAlex](https://help.openalex.org). In December 2026 it allowed about 100 searches a day for each network without a key, 1,000 with the free `AI_PAPERS_API_KEY`, and looking up one paper costs nothing. An answer with 429 says in `X-RateLimit-Remaining` what is left for the day. If that is nothing, or OpenAlex fails, Crossref answers a search by words. It has no citations and often no abstract, and wants one request a second.

`free` has the copy on arXiv first, then the one in PubMed Central, because many publishers turn programs away. PubMed Central does that too, so [pubmed.go](../internal/tools/pubmed.go) gets a paper there through the [interface for programs](https://www.ncbi.nlm.nih.gov/books/NBK25501/), as XML in the format of journals, which [jats.go](../internal/tools/jats.go) reads. Some publishers don't allow that. The abstracts of a search are kept like the excerpts of a web search, so a quote from one can be checked even if the paper can't be opened.

PubMed answers a program with a small check page in place of an abstract, so abstracts come from the same interface, in a format of their own. The two share one line, with half a second between requests. The model always gets the address of the page for people, and quotes are checked under it, because the owner opens a source from a note months later. That is also so when a model opens the interface itself (`efetch.fcgi` or `esummary.fcgi` with `db=pubmed` or `db=pmc`) for one paper. An address that asks for several has no such page and stays as it is.

### Web search

`web_search` asks the service that the owner chose in **Settings → AI → Search** ([search_settings.go](../internal/ai/search_settings.go)): SearXNG, Brave, Tavily, Exa, OpenRouter, or none. `AI_SEARCH_URL` (SearXNG, or `off`) and else `AI_SEARCH_API_KEY` (Brave) win over the settings. With **Auto**, and nothing in the environment, it asks a provider with a web search of its own, first the one of the cheap model: OpenRouter, OpenAI, Google Gemini or Anthropic at their official addresses (`searchProvider` in [connections.go](../internal/ai/connections.go)).

OpenRouter has no request for a search alone, only [a tool](https://openrouter.ai/docs/guides/features/server-tools/web-search) that any model can use while it answers. Folio doesn't give that tool to the model of the chat: the pages would come into its request without a call that the owner can see, and `since` and the next page would be missing. So [provider_search.go](../internal/ai/provider_search.go) makes a small request of its own with the cheap model, or else the one of the chat. It has to call the tool once, for exactly the query, and says nothing itself. The pages come as `annotations` beside its answer, and the costs are part of `cost` of the answer.

The engine is `parallel` in its mode `fast`, unless the owner chose another in the settings. In a comparison in December 2026 it found pages as good as the others for a fifth of the price: about $0.0015 and 3 seconds for ten pages with excerpts. Don't set `max_characters`, or it sends several times as much text.

### Sources

The model puts a source right behind what it says, as a link with the exact words of the page or note in its title: `[Nature](https://… "exact words")`. This is ordinary Markdown, so the answer stays readable everywhere, and the text needs no second format. Text that it writes into notes has the same links, and the guide tells agents over MCP to write them too.

A model can make up a quote. So at the end of a run in a chat, [sources.go](../internal/ai/sources.go) looks for each one and reports `sources` with the last event and with the message in the history, as `{url, quote, title?, check, page?, icon?}`, in the order of the answer. `check` is `found`, `unsupported` (when a configured [Decisions model](#decisions) judges that a verbatim quote does not support the claim written beside it), `missing`, or `unread` when the page could not be opened.

- Some models write the title as in JSON, `\"exact words\"`, which is no link in Markdown. `PlainTitles` in [cited.go](../internal/links/cited.go) takes the backslashes away before the answer is checked and saved, and [answerMarkdown.ts](../web/src/assistant/message/answerMarkdown.ts) reads such links too, while the answer is written and in older ones.
- `Says` in [quote.go](../internal/tools/quote.go) compares only letters and numbers, so other quotation marks, bold words or a source number in between don't matter. A word or a digit that differs does. Parts around `…` must come in this order.
- `Quoted` in [pages.go](../internal/tools/pages.go) uses the pages as the run read them, which stay in memory for a while. A page that is no longer there is opened again. For one that refuses, the excerpt of the search result has to do.
- Notes are compared as they are with the changes of the run. PDFs of the vault and of the web are compared [by their text](#pdfs), so a quote is `unread` when it is not there but a page has no text, as a scan. A quote that is there has its `page`, which Folio finds by itself. The label opens the PDF there, whatever the model wrote after `#`.
- All this takes at most 20 seconds, with the icons of the sites. A run never fails because of its sources.

The browser never asks a cited site for anything before the owner opens it. `GET /api/ai/icons/{site}` has the icon that the server got, for a month, and only PNG, JPEG, GIF, WebP or ICO.

In the browser, [sources.ts](../web/src/assistant/message/sources.ts) makes labels of such links, in comments too. Those have no check, because a comment keeps only its text.

A note has no place for a result of the check, so there it happens before the note is saved. [proofs.go](../internal/ai/proofs.go) looks at the sources that a change adds, as soon as the model makes it:

- For words that are `missing` or `unread`, the result of the tool gets `wordsNotFound`, `{sources: [{url, words, check}], message}`, once for each source. The model then corrects them or takes the claim out.
- At the end of the run Folio looks once more, and takes out words that it still doesn't find. A plain link stays.
- A source that was in the note before, or that another note has already, is not checked again, so moving and copying text costs nothing. The title of the owner for a link also stays when the link gets another address, and so does what an older version of the note brings back.
- A title with fewer than three words is no quote, as in the editor.

The editor shows a link with a title as a source if the title has at least three words (`isQuote` in [quotes.ts](../web/src/markdown/quotes.ts)). Shorter ones, which are often only the name of a page, look like any link and show the title in the card. A PDF export has ordinary links.

### Helpers

The owner can give two more [chat models](../docs/ai/set-up.md#use-a-strong-and-a-cheap-model) a role: `advanced` and `cheap` of the [model settings](#folio-http-protocol), each `{model, effort}`. [helpers.go](../internal/ai/helpers.go) has what they do.

- `ask_helpers` sends out one helper for each of up to eight tasks, side by side, with the cheap model or else the model of the chat. An optional `schema` (self-contained JSON Schema with `type: "object"` and `properties`) requires each helper to return compact, validated JSON (retrying once with the validation error if malformed). An optional per-task `role` (`cheap`, `default`, or `vision`) lets tasks that need visual inspection of PDF figures/charts or harder reasoning use the chat model (or the advanced model when the chat model cannot see pictures).
- `ask_advanced` asks the advanced model. It is offered only when that is another model or level than the one that works, and never in a scheduled task.

A helper is a run inside of the run, with the same loop, instructions of its own (`helperPolicy`, plus `structuredHelperPolicy` when `schema` is set; `adviserPolicy` for the adviser) and only tools that read. It can't send out helpers. It gets nothing but its task (and `schema` when set), so the task has to say everything, and its report or validated JSON object of up to 16 KiB is all that the assistant sees of its work. Helpers and parallel read batches share `staged` concurrently under `desk` (`sync.RWMutex`), while `pdf.Reader.busy` keeps uncached PDFium WASM sandboxes capped at one at a time.

Contiguous read-only tool calls in any step — local vault reads, web tools, and read-only MCP tools (`ReadOnlyHint` without destructive/mutating hints) — run concurrently (up to eight at a time) while preserving deterministic result ordering, activity logging, journaling, and loop detection (`circle`). Any mutation, interactive call (`ask_owner`, `read_canvas`), `guide`, `open_server`, `update_plan`, `pin_finding`, helper call, or non-read-only MCP call acts as a barrier between batches so reads after a write always see the staged change.

A report is in the journal of the run as soon as it is there, so after a restart only the helpers that had not finished start again. A helper that fails gives the assistant its error instead of a report, and the others go on. The calls and the tokens of the helpers count for the run: a helper makes up to 40 calls, `AI_MAX_CALLS` is for all together, and `cost` of an answer has an entry for each role and model.

**Run-scoped findings ([findings.go](../internal/ai/findings.go)).** Structured helper records and explicit `pin_finding` entries (offered with the `research` topic) are kept in run memory, up to 64 KiB, and replayed from the run journal on restart, never written to the vault. Records of helpers without room there are named in `notPinned`. When [room.go](../internal/ai/room.go) clears older tool results >1 KiB, it clears ordinary results first, then unstructured helper prose, and keeps pinned findings intact unless nothing else remains to free.

What a helper did is in the `activity` of the answer, as `{"kind":"helper","text":"Sent a helper for","query":"the HyDE paper","did":[…]}`, where `did` is a list of the same kind.

The cheap model also names chats and [suggests emoji](#suggest-emoji). [Summaries](#long-notes) stay with the model of the chat: a poor one would spoil everything after it, and only that model has the chat [in its cache](#compaction).

### Decisions

An optional `decisionModel` in `ModelSettings` enables closed-set judgment across four places ([decisions.go](../internal/ai/decisions.go)), using native Decisions endpoints (Gemini `POST /v1beta/decisions`, OpenRouter `POST /api/alpha/decisions`, OpenAI `POST /v1/decisions`) for models advertising `decision: true`, or Bifrost's Responses/tool-calling emulation (`BifrostContextKeyChangeRequestType = ResponsesRequest`) for any chat model:

1. **Search reranking (`rerankSemantic`).** When semantic vault search is active, widens the cosine candidate floor (`0.20`), scores up to 20 candidates on a 3-level relevance rubric (`4 s` timeout, cached by model/query/folder/candidates), drops scores below `0.65`, and falls back silently to normal cosine order on error or timeout.
2. **Claim-vs-source verification (`verifyClaims`).** After verbatim quote matching on a chat reply (`proveReply`), checks up to 24 `found` quotes (batches of 12, `6 s` per batch) against their immediately preceding claims; quotes scoring below `0.35` become `SourceCheckUnsupported` (`"unsupported"`), styled with a dotted amber underline and plain hover note. Failures leave citations `found`.
3. **Pre-turn skill and guide-topic routing (`routeBeforeTurn`).** Before turn 1 of a fresh run (and scheduled tasks), evaluates up to 16 unloaded auto-trigger skills and unloaded guide topics in one `3 s` `DecisionRequest` (`p >= 0.70`, capped at 2 skills and 2 topics). Matched skills load into `w.in.ActiveSkills` (`auto: true`, logged as `ActivityKindSkill`) and matched topics load into `w.known` on cold chats or `w.in.Guides` on warm chats so the cached system prompt prefix never changes.
4. **Assistant bulk screening (`screen_items`).** Assistant-only tool offered only when `decisionModel` is set (0 bytes added to `TestTheFixedTextStaysSmall` when unconfigured). Evaluates 1–32 vault notes/PDFs/documents/inline excerpts against 1–6 `predicate`, `choice`, or `score` questions in parallel (up to 8 workers), billed under `ModelRoleDecision` (`"decision"`) and logged as a collapsible `ActivityKindDecision` row with `ScreenSummary`.

### Other MCP servers

The owner sets up servers with [`MCP_SERVERS`](../docs/ai/mcp-servers.md) or **Settings → AI → MCP servers**, and the model decides when it needs one. This is the other direction of the [MCP server](mcp.md) that agents connect to, and shares no code with it. [internal/mcpclient](../internal/mcpclient/) talks to the servers, and [servers.go](../internal/ai/servers.go) decides what the model may do with them.

- **What the model knows.** The input of each chat message and each comment has `servers`: the name of each, what it says about itself and the names of its tools, in up to 6 KB for all together. `greet` learns that in the background when Folio starts and when the owner saves a server or provider in Settings (`connectionsSaved`), and again for a server that didn't answer, at most every ten minutes. An answer that comes after another save doesn't count, because it can be from the old address. It is only in memory, and nothing waits for it. What a server says goes into the input as data, never into the instructions.
- **Opening.** `open_server` connects to one and brings its tools into the run, so a message without a need for it costs no connection and no long list of tools. A server that the owner mentions is open from the start: those in `servers` of the request are connected side by side. One of them that can't be reached becomes a remark in the input and at the end of the answer. All are closed when the run ends. After a restart, `repeat` opens those again that the run had opened.
- **Named in a note.** Project notes, skills, automations and the property `instructions` can name a server, as in "Look up new words in @English". `serverPolicy` says what that means, and the model opens the server when the message needs it. Nothing opens it from the start: that would cost a connection and its list of tools in each message, also in one that only fixes a comma. In the editor, [serverNames.ts](../web/src/editor/marks/serverNames.ts) offers the names after an `@` in these places and makes labels of them. Elsewhere in a note, the assistant doesn't follow the text, so `@English` is only text there.
- **Named in an answer.** The policy asks for `@English` in answers too. `labelNames` in [messageMarkdown.ts](../web/src/assistant/message/messageMarkdown.ts) makes the same labels of servers and files as in a message of the owner, when a piece of the answer is drawn. They are drawn again only when the text or what it names changes, so that a selection in the answer stays.
- **Tools** are called `server__tool`. They are not part of [the tools of every AI](tools.md), because they come from outside. The schema of a server is passed on as it is. A call of a tool whose server isn't open returns `open_first`, for example because an earlier answer had it.
- **Asking.** Without `askFirst` in [the owner's settings](#instructions-and-memory), which is the default, calls run at once. With it, `Tool.Asks` in [session.go](../internal/mcpclient/session.go) has the rule, and its reasons are in the [security model](security.md#untrusted-documents-and-integrations). The run sends `{"ask":{"id":"…","server":"…","tool":"…","arguments":"…"}}` and waits up to five minutes for `PUT /api/ai/runs/{id}/calls/{call}` with `{"allow":true}` or `{"allow":false}`. The answer returns 404 when nothing waits for it. After a question without an answer, the rest of the run asks nothing more and declines.
- **Results** are cut to 16 KiB each. They go into the transcript of the chat like other results.
- **Pictures** in a result, up to 8 with 8 MiB together, are [shown to the model](#what-a-chat-remembers) and stay in the chat. `resultOf` in [session.go](../internal/mcpclient/session.go) looks at the bytes, not at the type that the server names, and gives each an ID from its content. The ID stands in the text where the picture was, and in `pictures: [{picture, width, height}]`. They are no files, because one search can bring many that nobody wants. A run holds the newest 64 MiB as they came. For an ID from an earlier message, it takes the copy that the model saw. The journal has them, so a run that goes on after a restart doesn't ask the server again.
- **Files:** `save_file` in [received.go](../internal/ai/received.go) makes a file of such a picture. Many servers give the address of a picture or sound instead, which is for [`download`](#files-from-the-web). `{from, name}` returns its `id` and `path`, and `attach_file` or the text of a note can show it. A file with the same content is used again. Sounds inside a result are not taken. A scheduled task can't save files.
- **What was used** is in the `activity` of the answer, as `server`: `{server, tool, arguments, status}`, where `status` is `done`, `failed`, `declined`, or `unknown` when the server may have done something but didn't answer. A run that fails after a call names it in its error.
- **A call that a server turns down** with a JSON-RPC error for a request that it did not carry out (`-32700`, `-32600`, `-32601` or `-32602`, for example because an argument is missing) is `failed`, like a result with `isError`. The model gets the server's message and can correct the call. After a time-out, a lost connection or any other error it is `unknown`, and the model is told not to repeat a call that changes something.

To try it without a real service, start the server of the pictures with `node scripts/screenshots/tracker.mjs 9123` and set `MCP_SERVERS='[{"name":"Tracker","url":"http://127.0.0.1:9123/mcp"}]'`.

### Python sandbox

When `AI_SANDBOX_URL` is configured (typically `unix:///run/sandbox/sandbox.sock` via [compose.sandbox.yaml](../compose.sandbox.yaml), or a local `http://` address in development), chats and text comments gain the assistant-only `run_python` tool ([internal/ai/sandbox.go](../internal/ai/sandbox.go)) and `save_file` is enabled even without MCP servers. When `AI_SANDBOX_URL` is empty, neither the tool nor `sandboxPolicy` is sent (zero bytes added to the fixed-text budget).

- **Transport and client.** [internal/sandbox](../internal/sandbox/sandbox.go) talks HTTP over a Unix domain socket or local TCP endpoint (never following redirects), capping responses to what the allowed outputs take and validating returned image dimensions and UTF-8 text outputs. The model gets `unavailable` only when no answer came, and otherwise `no_result` with the reason.
- **One script at a time**, for predictable memory use on a Raspberry Pi 5. They queue in the Go client, so the time of a script starts when it is its turn. When the client hangs up, because the owner stopped the answer, `server.py` ends the script.
- **Stateless execution.** [sandbox/server.py](../sandbox/server.py) runs each call in a fresh isolated `python3 -I -B -u` subprocess with a sanitized environment, `MPLBACKEND=Agg` with a pre-warmed font cache, `RLIMIT_CPU`/`RLIMIT_FSIZE`/`RLIMIT_NOFILE`, and a 30-second process-group `SIGKILL` timeout. A small launcher sets the limits and then becomes the script. After each script, all processes that it left behind are ended too, which needs Linux. In the image, `SANDBOX_SHARED_DIRS` names the other folders where a script can write (`/tmp`, `/dev/shm` and the one of the socket), and the server clears them before and after each script.
- **Read-only vault inputs.** `files` resolves up to 16 live notes, attachments or ZIP entries (16 MiB total) through `Call.ReadFileBytes` against `staged` (including unsaved editor text and staged edits) and blocks `linkOnly` files before contacting the sidecar. Mounted files are made read-only under `inputs/<path>` and wiped after each call.
- **Validated outputs.** stdout keeps its start and stderr its end, where a traceback is, 16 KiB of each. `outputs/result.json` (up to 32 KiB, strict JSON without `NaN` or `Infinity`, nested up to 1,000 deep) returns inline as `result`; up to 4 PNG/JPEG plots (8 MiB each) return via `received` as vision images so the model inspects its own plots before persisting them with `save_file`; up to 4 UTF-8 data files (`.csv`, `.tsv`, `.json`, `.txt`, 4 MiB each) are also saveable with `save_file`. Symlinks in `outputs/` are rejected via `O_NOFOLLOW`.
- **Replay and audit.** Each finished `run_python` step flushes to `ai_steps` so restarts replay the saved result and outputs without re-running Python. `activity` records every execution as `kind: "code"` with a `CodeRun` payload (`code`, `files`, `stdout`, `stderr`, `exitCode`, `timedOut`, `durationMs`) displayed as an inline collapsible disclosure in [Did.tsx](../web/src/assistant/answer/Did.tsx). Scheduled tasks and helpers never receive `run_python`.

### Scheduled tasks

An automation (scheduled task) is a note in the hidden `Automations` folder ([Automations](../docs/ai/scheduled-tasks.md)) with the properties `schedule` and `writes`, and maybe `servers`. The server runs it, because no browser may be open. **This is the only place where an AI of Folio works without a message of the owner**, so it has two locks of its own: what the owner agreed to, and where a run can write.

| File | What it does |
| --- | --- |
| [schedule.go](../internal/schedule/schedule.go) | Reads a schedule in words, and finds the next time. The web app has the same words in [schedule.ts](../web/src/tasks/schedule.ts), only for its dialog. |
| [templates/tasks.go](../internal/templates/tasks.go) | Reads the task in a note, and its **terms**: a hash over its text, the schedule, the target and the servers. |
| [tasks.go](../internal/ai/tasks.go) | What the owner agreed to, and the routes. |
| [task_made.go](../internal/ai/task_made.go) | Turns on what the assistant made for the owner. |
| [task_follows.go](../internal/ai/task_follows.go) | The other notes that a run follows, and whether somebody else changed them. |
| [task_run.go](../internal/ai/task_run.go) | Starts runs at their time and keeps their results. |
| [task_changes.go](../internal/ai/task_changes.go) | Lets a run change its target and nothing else. |
| [web/src/tasks](../web/src/tasks/) | The strip above an automation, the dialog, the list and the cards in the chat. |

**The agreement.** A note can come from an import, from Git, an agent or the assistant, so it never says whether its task is on. The table `ai_tasks` in `state/app.sqlite` does, with the terms, the revision of the note, the tools that the owner allowed and the last result. `PUT /api/ai/tasks/{id}` turns one on. It needs the `hash` of the note as the owner sees it, and returns 409 for any other.

The only other way is in [task_made.go](../internal/ai/task_made.go), for a task that the assistant wrote in a chat of an owner without `askFirst`. The note comes only when somebody [makes the changes](#how-a-change-is-made) of the answer. So `ai_tasks_made` keeps its path and its terms for a day, and `turnOnMade` turns the task on when a note with exactly these terms is there. One that was there before keeps its state: a change of the assistant doesn't pause it, and doesn't turn it on either. That goes for a paused one too, so what an agent wrote into its note still waits for the owner.

A task runs only while its note has the terms of the agreement. When they differ, `ownerChanged` walks through the history of the note. If every revision that changed the terms has the source `browser`, the owner made the change, and the agreement moves along. Otherwise the task is paused. That is why the browser marks its operations with `assisted` when they do what the assistant proposed: they get the source `assistant`. An unsent edit of the assistant is never merged with one of the owner in the outbox. What Git or an agent changed is a revision of its own, so a later edit of the owner can't hide it.

A run follows the [project notes](#project-notes) around its target like its prompt. So the agreement has their versions too, and `ownProjects` looks at every change since then. One of the assistant counts as the owner's, except with `askFirst`. For any other the task pauses with `project`. A run can use every skill, so the notes in `Skills` are treated the same way with `skillsOf` and `ownSkills`, and the task pauses with `skill`. When the target is a page, the same goes for the [instructions](#instructions-of-a-note) in it: the agreement has their hash, `ownNote` looks at the changes, and the task pauses with `note`.

**A run** is `generate` with other instructions, in `taskPolicy` of [policy.go](../internal/ai/policy.go). It has the model of a normal question, two hours, and takes one of the 16 places.

- It has the tools that read, without `read_canvas`, and those in `inTask`: `create_note`, `create_folder`, `patch_note`, `write_note`, `attach_file` and `edit_sheet`. `limited` checks the target at each call, and `keep` checks it again before it saves. The vault checks the folder a third time with `RestrictedFolder`. Only links in other notes may change with it: when a new note has a name that they use for another one, Folio writes the folder into them. A project note is never part of the target, and a run can't change the property `instructions`, or it could tell the next one what to do. Only a new note may have it, exactly as in its template.
- Its changes are staged like those of a chat, and saved only after a successful answer: one operation for each note, with the source `task` and the text that the run saw as its base. So they merge with what was written meanwhile, and with edits that a browser still has to send. `pages` of the result has the IDs of the notes that were saved, also when a later one failed.
- With `askFirst`, a run has only the MCP servers in `servers` of the note. A tool with `Tool.Asks` runs only if the agreement allows it, and is declined otherwise. Without it, a run can open all servers and use all of their tools, and `servers` only says which are open from the start. A mention in the text counts for nothing.

**Time.** All times are in the zone of the server. `Handled` is the time up to which nothing is left to do, so a task that was missed several times runs once. A time that the clock skips comes later, and one that it shows twice counts once. One task runs once at a time, and two tasks run side by side. `Close` stops a run. If it has done nothing on another server yet, it starts again with the server. One that the owner started with **Run now** doesn't, as its time has not come: its result says that Folio stopped. Otherwise nobody knows what was done, so it counts as failed. The same is true after a crash. The agreement notes when a run starts and when it begins to save, so the result of a run that never ended says whether some of its changes can be in the notes. Which task is running is only in memory: a task whose result could not be saved runs again at its next time.

**Panics.** `survive` in [errors.go](../internal/ai/errors.go) keeps a panic in a run, a task or the scheduler from ending Folio. It logs the stack. A chat run ends with an error as its last event, a task as failed, and the scheduler tries again in a minute. A panic while Folio connects to an MCP server counts as a server that can't be reached. In the tests of both packages a survived panic fails the test, unless the test made it.

**Pauses.** Three failures in a row pause a task. One whose note is in the trash, or has had no schedule for ten minutes, loses its agreement.

**In the chat,** `tasks` of the last event and of the answer in the history has the paths of the tasks that the answer wrote. The browser shows a card for each, with **Turn on** if it is off. The model learns how to write one from the topic `schedule` of [the guide](tools.md#the-guide).

See [tests of tasks](../internal/ai/tasks_test.go) and [of schedules](../internal/schedule/schedule_test.go).

In a test of a run, `script` in [saving_test.go](../internal/ai/saving_test.go) answers with one tool call after the other. The test fails when one is refused, unless `failing` marks it. With or without `script`, it fails when a call has an argument that the tool doesn't have.

See [run tests](../internal/ai/work_test.go), [tool examples](../internal/ai/tools_test.go), [tests of kept changes](../internal/ai/staged_test.go) and [service tests](../internal/ai/service_test.go) for integration and rejection cases.
