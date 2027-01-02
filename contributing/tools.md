# Tools for AI

**One set of tools for every AI.** The [assistant](ai-protocol.md) in the app and the agents that connect over [MCP](mcp.md) use the same tools, with the same names, descriptions, arguments and results. What one can do, the other can do too. Both also get the same [guide](#the-guide), which explains how to work with Folio.

The tools are in [internal/tools](../internal/tools/). `Shared` in [tools.go](../internal/tools/tools.go) lists them in the order that a model sees. [Find and read](../docs/agents/tools.md#find-and-read) and [Change files and discussions](../docs/agents/tools.md#change-notes-and-files) describe each one. Multi-format document readers (`.docx`, `.xlsx`, `.pptx`, `.epub`, `.ipynb`) live in [internal/document](../internal/document/) (pure Go, bounded ZIP/XML/memory limits and SHA-256 LRU cache) and plug into `read_asset`, `grep`, `open_url`, `download`, and quote verification via `Read`, and into vault indexing via `ExtractSections`.

## What differs

Only the place where a change happens. A tool describes a change as an operation of the vault and hands it to `Changes` in [change.go](../internal/tools/change.go). Each side has its own implementation of that interface:

| | Assistant | MCP |
| --- | --- | --- |
| Code | [ai/changes.go](../internal/ai/changes.go) | [bridge/change.go](../internal/bridge/change.go) |
| A change | Is kept until the run is over. Then [the browser or the server](ai-protocol.md#how-a-change-is-made) makes it. Only what `download` brings, or `duplicate_file` [out of a ZIP](ai-protocol.md#zip-files), is [saved at once](ai-protocol.md#files-from-the-web). | Is saved in the vault at once. |
| The open note | Its text in the editor, including what is not saved yet. | Its saved text. |
| Undo | In the editor when the note was open, or in the version history. | In the version history. |
| Later calls | See the vault with the changes of the run so far: [ai/staged.go](../internal/ai/staged.go). | See the vault. |
| Repeated calls | Don't happen. | Return the first result, by `idempotencyKey`. |
| What may be changed | A selection limits the changes of the open note. | The scopes and the folder of the grant. |
| Canvases | The page that started the run draws them. | Any browser that has Folio open draws them. |

A run changes nothing while it works, so that it leaves nothing half done and its edits meet the text in the editor. It only adds new files. A [scheduled task](ai-protocol.md#scheduled-tasks) works the same way, but `limited` in [ai/task_changes.go](../internal/ai/task_changes.go) allows it much less.

## Icons

**The icon of a note is an emoji or a picture.** An emoji is the start of the file name, as in `🏖️ Porto.md`. A picture is a file at `assets/page-icons/{note ID}.png`, and it wins when a note has both. So `set_icon` can change two files. It does that as one `move` of the note with `Icon` in its [adapter fields](../internal/vault/adapter.go), so that either both change or none.

**The owner's icons are pictures that any note can get.** They are at `assets/page-icons/own/`, named by what they show. The app puts there what the owner uploads, has painted or cuts out, and gives the note a copy. So a note keeps its icon when the owner deletes the picture there, and the cleanup never takes one of these away, although nothing mentions them. The picker shows them together with the pictures that notes have, each once by its hash ([ownIcons.ts](../web/src/icons/ownIcons.ts)). When a note gets another icon in the browser and nothing else has the one before, that one moves there too.

The server makes the picture small, and a PNG, in [tools/icon.go](../internal/tools/icon.go). The assistant sends it to the browser with the action `icon`. The picture belongs to the note, so an agent with the grant for a folder can change the icons of its notes, but can't open or change the folder of the pictures.

## Collapsed sections

`fold_sections` collapses and opens headings and collapsible blocks, by their titles. [What is collapsed](sync.md#collapsed-sections) is not in the file, so this is no operation of the vault: a `Change` has `Folds` instead. MCP stores them at once, and the revision of the note stays the same. The assistant sends them to the browser with the action `fold`, after all other changes, and the note shows them at once. When no browser takes the changes, the server stores them. Scheduled tasks and helpers don't have the tool, and chats and comments get it with the topic `collapse` of [the guide](#the-guide).

## Paths and quotes

A model copies a path or a quote from what it read, but it writes `ü` as one letter, also when the file has a `u` with a separate mark. So a lookup takes an exact match first, and else compares [the NFC form](sync.md#names-and-texts-in-another-unicode-form). When several places fit then, it finds none. Use what does this, and don't compare paths yourself:

| For | Use |
| --- | --- |
| A file or folder that a call names | `entry`, `file`, `note` or `folder` of the `Call`, or `At` outside of the tools, all in [files.go](../internal/tools/files.go) |
| A path for something new | `destination`, or `Place` outside of the tools. It keeps the names of the folders that are there, so that no second folder comes that looks the same. The new name stays as the model wrote it. |
| A path for something new or moved | `Free`. `change` of the `Call` does it for every tool. It says when the path is taken, also by a name that only looks the same, when it has the wrong ending, or when it leads through a file. |
| Text that a call quotes | `Locate` in [change.go](../internal/tools/change.go). The change or comment then has the text of the note, not that of the quote. In a file from Windows, it also finds a quote with `\n`, and the new text gets the line breaks of the file. When nothing else fits, it takes plain quotation marks, dashes and spaces for those of a printed text, such as `'` for `’`. `inPlaceOf` in [written.go](../internal/tools/written.go) then keeps the marks of the note in all that an edit leaves as it is. On failure, [diagnose.go](../internal/tools/diagnose.go) returns selection-scoped `matches` (with line, UTF-16 `from`, and context) for repeats or `closest` (bounded to 300 bytes) for near misses. |
| Line-anchored edits | [anchors.go](../internal/tools/anchors.go) tags lines as `<line>#<2-char-hash>\|` (opt-in `lines: true` on `read` and `read_asset`, and on the assistant's `editable`/`wholePage`) for `patch_note` `start`/`end`/`after`. Accidental echoed prefixes are stripped, lines longer than one read omit anchors and require `expectedText`, and stale anchors fail loudly with selection-scoped `nearby`/`movedTo` instead of silently relocating. The hash of a line that is there more than once, such as a blank one or `}`, also has the lines up to the closest unique ones above and below. So `FormatAnchored` needs the whole text, not only the part that it tags. |

## Exceptions

These are all of them. A test in [cmd/workspace](../cmd/workspace/tools_test.go) compares what both sides offer and fails for any other difference.

| Only for | What | Why |
| --- | --- | --- |
| MCP | `upload_asset`, `import_asset` | They bring in files from the agent's machine. The assistant has none, and the owner uploads files in the chat. `import_asset` is part of the local client. |
| MCP | `clear_trash`, `git_status`, `git_sync` | They are about the whole vault, can't be undone or leave the server. Each needs a grant of its own, and the owner has a button for them. |
| MCP | `list_ai_logs`, `read_ai_log`, `list_ai_chats`, `read_ai_chat` | Debugging tools for inspecting full AI provider HTTP requests and responses (when `Log AI calls` is enabled) and saved AI chats with their costs, activity and transcripts. Needs the `logs` scope; the assistant doesn't inspect its own raw wire logs and has `search_chats` for earlier chats. |
| MCP | The arguments `expectedRevision` and `idempotencyKey` of tools that change something | They protect a change that is saved at once against edits by others and lost answers. |
| Assistant, not in scheduled tasks | `control_app` | Controls the owner's open browser UI (navigation, layout, preferences, Find, PDF export). External agents have no Folio UI to drive, and scheduled tasks run unattended. |
| Assistant, in the chat | `remember` | The [memory](ai-protocol.md#instructions-and-memory) is about the owner and not in the vault. Other agents have a memory of their own, and must not read this one. |
| Assistant | `read_memory` | The same. It is there when a line of the memory has details. |
| Assistant | `open_server` | It brings the tools of an [MCP server](ai-protocol.md#other-mcp-servers) that the owner set up. An agent connects to servers itself. |
| Assistant, not in scheduled tasks | `save_file` | It keeps a picture or generated file that an [MCP server](ai-protocol.md#other-mcp-servers) or the [Python sandbox](ai-protocol.md#python-sandbox) returned. For one that a server only named, there is `download`. An agent gets the files of its servers or shell itself and adds them with `upload_asset`. |
| Assistant, not in scheduled tasks | `run_python` | It runs isolated, offline Python 3 in the optional [sandbox sidecar](ai-protocol.md#python-sandbox) for verified math, statistics and plotting. External agents already have a shell of their own, and scheduled tasks run unattended. |
| Assistant, not in scheduled tasks | `make_picture` | It uses the owner's [image model](ai-protocol.md#pictures-in-a-chat), and each picture costs money. The chat shows it below the answer. An agent makes pictures itself and adds them with `upload_asset`. |
| Assistant, in a comment on a picture | `edit_image`, `draw_on_image` | They change [the picture that the comment is about](ai-protocol.md#image-comments). The first one uses the owner's image model, and only the browser can draw. An agent changes a picture itself and adds the copy with `upload_asset`. |
| Assistant, not in scheduled tasks | `search_chats` | It finds and reads [earlier chats](ai-protocol.md#chats-without-a-note), and what was said before [a summary](ai-protocol.md#compaction). An agent gets to see the notes, and not what the owner said to the assistant. |
| Assistant | `ask_helpers`, and `ask_advanced` outside of scheduled tasks | They send a question to [another model of the owner](ai-protocol.md#helpers), which costs money and only reads. An agent has helpers of its own. |
| Assistant, when a Decisions model is set | `screen_items` | Evaluates 1 to 32 notes, files, or excerpts in parallel against closed-set predicate, choice, or score questions using the owner's Decisions model. Costs money and reads only; external agents run their own models. |
| Assistant, in the chat | `update_plan` | It shows the [steps of long work](ai-protocol.md#the-plan) in the chat. An agent has a chat and a plan of its own. |
| Assistant, in the chat | `ask_owner` | It [asks the owner](ai-protocol.md#questions-to-the-owner) and waits for the answer in the chat. An agent asks in its own chat. |
| Assistant, with topic `research` | `pin_finding` | Keeps compact [run-scoped findings](ai-protocol.md#helpers) in working memory while Folio clears older tool results during long research. An agent manages its own context window. |
| Assistant | The argument `finalReply` of tools that change something | It ends the turn with the last change and saves a call to the provider. |

The tools of [other MCP servers](ai-protocol.md#other-mcp-servers) are not on this list. They come from outside, and only the assistant gets them.

**Transcribing a recording is not a tool**, for either side. The words are in the note as Markdown, so every AI reads them like other text. The browser cuts long recordings and knows where the text goes, and each minute costs money, so the owner starts it.

A few limits differ too. The assistant gets shorter results, because it sends all of them again with each step. In a comment it has [the tools of the chat](ai-protocol.md#comments), apart from those that need the chat itself. A scheduled task has the tools that read, except `read_canvas`, which needs a browser, and of the others only `create_note`, `create_folder`, `patch_note`, `write_note`, `attach_file` and `edit_sheet`: it can't delete, move, comment, draw, download or change attachments other than sheets. Helpers can't download either. `web_search` is there on both sides once a [search service](../docs/ai/set-up.md#add-web-search) is configured. Without one, the assistant uses the search of a provider that has its own: OpenRouter, OpenAI, Google or Anthropic. An agent doesn't get that search, because each one costs the owner money, and agents have a search of their own. `search_papers` costs nothing, so both sides have it, unless the owner turned it off.

## The guide

**What a model gets with every message costs time, money and attention.** So it has only what most requests need. The rest is in topics, which work like the skills of a coding agent: a model always sees the name and the description of a topic, and loads the text with `guide` when a request is about it.

| Part | Where | Who has it |
| --- | --- | --- |
| Basics: links, tags, templates, skills | [guide/basics.md](../internal/tools/guide/basics.md) | The assistant always. An agent calls `guide` without a topic. |
| Topics: `canvas`, `sheets`, `widgets`, `comments`, `views`, `charts`, `schedule`, `skills`, `research`, `icons`, `collapse` | [guide/](../internal/tools/guide/) and `Topics` in [guide.go](../internal/tools/guide.go) | Whoever loads them |

The assistant gets a topic in one of three ways:

1. **By a word or a sign.** `Words` in the owner's message, such as “draw”, or `Signs` in the text that it is about, such as `.excalidraw`, load the topic before the model starts. This is only a shortcut, and it only knows English.
2. **By its own choice.** The model compares the request with the descriptions and calls `guide`. This works in every language, and for requests that name nothing.
3. **From earlier.** A chat keeps its topics, also after it was compacted.

`Tools` of a topic come together with it. Until then the assistant doesn't see them, and a call returns `guide_first`. MCP clients keep one list of tools, so they always see all of them, and the description of such a tool names the topic to read first.

### Write a topic

A topic is worth it for something that needs a page of explanation, or tools of its own, and that most requests are not about. A few lines belong in the basics or in the description of a tool.

The description decides whether a model loads the topic, so it is the most important part:

- Say what it is about, then **ALWAYS load this when** and what the owner wants, in the words that an owner uses. Name also what they ask for without knowing the word, such as “a floor plan”.
- Say what the model must **not** do instead, such as drawing with characters.
- End with **Not for** and what is close but different, such as a flowchart in a note.
- Stay below 1,024 bytes. Every message pays for it.

Then try it with the real model: about ten requests that should load it, direct ones, indirect ones and some in another language, and as many that should not. When it fails, change the description, not the text. [A test](../internal/ai/earlier_test.go) fails when the text that every message starts with gets too long.

## The user docs

**The guide is for the model, and `help` is for the owner.** The guide says how a model changes notes. How a person records a voice note, works offline or turns on Git is in the [user docs](user-docs.md), and `help` in [help.go](../internal/tools/help.go) reads them. Without a page it returns the names and descriptions of all pages, so a new page needs nothing else than a good description.

The pages are [built into the server](../docs/pages.go). So they fit the version that runs, also without internet. Links in them lead to the website, because an answer can repeat them. Pictures are left out. A changed page is there after the server is built again.

## Add or change a tool

1. Write it in the file of its topic in [internal/tools](../internal/tools/) with `Define`. The struct of its arguments is the schema: a `jsonschema` tag describes a field, and `omitempty` makes it optional.
2. Read through `Call.Files`, and change something only through `Call.Changes`. Then the tool works on both sides. Never call the vault store directly.
3. Return a `problem` for a mistake that the model can correct, with a message that says how. Any other error is a fault of the server.
4. Say in `Needs` which access an agent must have for it, and set `Changes` if it changes something. Such a tool is off in scheduled tasks. To allow it there, add its name to `inTask` in [ai/task_run.go](../internal/ai/task_run.go).
5. Give it the words for the owner: `Activity` while it runs (“Reading…”), and `Did` for the list of what the assistant did (“Read”). `Did` stands before a query, an address or a path. Leave it out only when the owner has no use for knowing.
6. Add it to `Shared`, with a test beside it.
7. If it needs a [new kind of change](#a-new-kind-of-change), add that on both sides.
8. Describe it in the user docs, in [Tools for agents](../docs/agents/tools.md). Agents outside of this repository depend on names and fields, so change those only for a good reason. A [test](../cmd/workspace/tools_test.go) says when the page lacks a tool, a field or a topic.

A tool belongs to one side alone only when the other one can't have it. Then define it there, add it to the table above and to the list in the test.

New syntax for notes goes into the [guide](#the-guide), so that both sides learn it.

### A new kind of change

| Where | What to add |
| --- | --- |
| [tools/change.go](../internal/tools/change.go) | What the tool tells about the change, in `Change` or as a method of `Changes`. |
| [bridge/change.go](../internal/bridge/change.go) | How it is made at once, for an agent. |
| [ai/wire.go](../internal/ai/wire.go) | A `ChangeKind`, and what the browser has to know in `VaultAction`. Then run `./scripts/check.sh --fix`. |
| [ai/changes.go](../internal/ai/changes.go), [ai/staged.go](../internal/ai/staged.go) | How it is kept until the run is over, and what the next tools see of it. |
| [assistant/workspace.ts](../web/src/assistant/run/workspace.ts) | How the browser makes it. |
| [ai/saving.go](../internal/ai/saving.go) | How the server makes it when no browser does: `changeOf` turns it into an operation, and `check` says what else may have changed meanwhile. Nothing warns when a kind is missing here. |
