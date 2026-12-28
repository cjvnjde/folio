# Architecture

Folio is one Go module and one npm package in a single repository. A deployment has **one owner, one persistent volume and one writer process**. Multiple browsers are independent clients, not separate vaults. There is no Node runtime in the production image, public signup, background queue service or client-side Git.

```mermaid
flowchart LR
  subgraph Browser
    Editor[React and CodeMirror] --> Client[Sync client]
    Client <--> Cache[(Trusted IndexedDB)]
    Editor --> Assistant[Assistant UI]
  end
  subgraph Go process
    API[Session and HTTP API] --> Store[Serialized vault store]
    MCP[Scoped MCP adapter] -->|write| Store
    Watch[Filesystem reconciliation] --> Store
    Store --> Vault[Markdown and attachments]
    Store --> State[(SQLite and recovery blobs)]
    Git[Git worker] -->|checkpoint| Vault
    Git -->|import| Store
    AI[AI service] --> Tools[Shared tools]
    MCP --> Tools
    Tools -->|read| Store
  end
  Client <-->|HTTPS and invalidations| API
  Assistant <-->|snapshot and streamed proposal| AI
  Assistant -->|validated changes| Editor
  AI -->|changes that no browser took| Store
  AI <-->|public pages and search| Web[Web sources]
  AI <-->|when the model needs one| Servers[Other MCP servers]
  AI <-->|explicit requests| Provider[Optional model endpoint]
  Git <--> Remote[Optional private remote]
```

The arrows to AI and the browser API share the same origin and session checks. A run of the AI only reads the vault, goes on without a browser and also [after a restart](ai-protocol.md#a-run-goes-on-by-itself). What it changed is saved when it is over, except for new pictures and downloads, which are saved at once. The assistant and MCP agents use [the same tools](tools.md), and only what happens to a change differs. The assistant can look up live files across the vault. A browser that shows the note validates the edits, stages background notes in CodeMirror states and sends file changes through the normal outbox. Without one, the server [saves the changes itself](ai-protocol.md#how-a-change-is-made). The outcome controls the reply shown in private history. MCP writes and two-way Git imports, by contrast, call the server's mutation service directly.

## Where to make a change

| Concern | Start here | Responsibility |
| --- | --- | --- |
| Startup and CLI | [cmd/workspace](../cmd/workspace/) | `config.go` reads and checks every environment variable, `serve.go` opens and closes the services in order, and `main.go` has the admin commands. |
| Browser API | [internal/server](../internal/server/) | `routes.go` lists every route and `wire.go` their JSON bodies. `server.go` applies the request policy, `session.go` signs in and out, `auth.go` stores the owner, devices and sessions, and the other files hold the handlers by area. |
| Vault | [internal/vault](../internal/vault/) | The comment at the top of `store.go` follows a change through the files: `apply.go` accepts it, `mutation.go` makes it, `publish.go` adds what follows from it and `journal.go` writes a batch that survives a crash. `reconcile.go` takes over edits of the files. `portable.go` has the manifest and the comment files beside the notes. `types.go` defines the wire data, `errors.go` the errors a caller can tell apart. |
| Text and links | [internal/merge](../internal/merge/), [internal/links](../internal/links/) | Three-way text reconciliation, edit provenance, anchor mapping, tags and link rewriting. `vault/index.go` maintains references and `vault/search.go` searches notes. [internal/offset](../internal/offset/) counts UTF-16 units: every position in the API is one, while Go counts bytes. |
| Tools of every AI | [internal/tools](../internal/tools/) | What the assistant and MCP agents can do, defined once. [Tools for AI](tools.md) has the rule and its exceptions. |
| Optional integrations | [internal/ai](../internal/ai/), [internal/bridge](../internal/bridge/), [internal/mcpclient](../internal/mcpclient/), [internal/backup](../internal/backup/) | Model requests and private chat, MCP authorization and direct changes of agents, the MCP servers that [the assistant uses](ai-protocol.md#other-mcp-servers), [scheduled tasks](ai-protocol.md#scheduled-tasks), Git checkpoints and replication. The comments in `ai/routes.go`, `bridge/bridge.go` and `backup/worker.go` say what each file does. |
| Page addresses | [vault/address.ts](../web/src/vault/address.ts), `LinksTo` in [vault/paths.go](../internal/vault/paths.go) | Builds and reads readable addresses. The code is the end of the file ID in base 36: six characters, or more when files clash. An address that fits several files asks which one to open. Links stored in notes and chats keep the ID. |
| Client contracts | [web/src/api](../web/src/api/), [tygo.yaml](../tygo.yaml) | One function per route and the same-origin requests behind them. `wire/` holds the body types, generated from the Go types by [scripts/check.sh](../scripts/check.sh). |
| Web app | [web/src](../web/src/) | See [web app folders](#web-app-folders). |
| Packaging | [web/vite.config.ts](../web/vite.config.ts), [web/pack.ts](../web/pack.ts), [web/embed.go](../web/embed.go), [Dockerfile](../Dockerfile) | Versioned static shell and offline dependencies, production embedding, non-root image. The build keeps text files only as Brotli and gzip, and [files.go](../internal/server/files.go) sends the one that the browser reads. |

The Go packages depend on each other in one direction: `offset`, then `links` and `merge`, `vault`, `templates` and `backup`, then `pdf`, which depends on none of them, and `tools`, which also has the pages of [docs](../docs/pages.go), then `ai`, `bridge` and `server`, which only `cmd/workspace` puts together. `mcpclient` depends only on `offset`, and these on nothing: `schedule`, `bell`, which tells those who wait that something changed, and `wire`, which reads requests and writes answers. `ai` uses all four, and `server` uses `bell` and `wire` too.

`ai` sees the vault through the `Files` interface of `tools`, which has no way to change anything. Only two files there write to the vault: `saving.go`, for new pictures and for changes that no browser took, and `task_changes.go`, for scheduled tasks.

### Adding something

| To add | Change these, in this order |
| --- | --- |
| A route of the browser API | Its body in [wire.go](../internal/server/wire.go), the handler in the file of its area, a line in [routes.go](../internal/server/routes.go). Then run `./scripts/check.sh --fix`, add a function in [web/src/api](../web/src/api/) and describe it in the [API reference](api.md). |
| A setting of the server | A field in the `Config` or `Settings` of the package that uses it, then [config.go](../cmd/workspace/config.go), `.env.example`, `compose.yaml` and the [table of all settings](../docs/reference/settings.md). No other file reads the environment. |
| A choice in the settings dialog, for one browser | `SettingsValues` and its control in [Settings.tsx](../web/src/settings/Settings.tsx), then how it is read back in [preferences.ts](../web/src/app/preferences.ts). |
| A choice or other data for all devices | A table and a route of its own, because there is no common place for them. [words.go](../internal/server/words.go) is a short example. [ownWords.ts](../web/src/spelling/ownWords.ts) is its side in the browser, and keeps what changes offline. A switch for the assistant is a column of `ai_personal` in [memory.go](../internal/ai/memory.go). |
| A use of AI with a model of its own | A field in `ModelSettings` of [wire.go](../internal/ai/wire.go) and its check in [models.go](../internal/ai/models.go). Then a `ModelUse` in [models.ts](../web/src/settings/models.ts) and its `ModelGroup` in [ModelSettings.tsx](../web/src/settings/ModelSettings.tsx), which has the search, and a place for a switch. |
| Another kind of change to a file | An `OpKind` in [types.go](../internal/vault/types.go) and its case in [mutation.go](../internal/vault/mutation.go), then a method in [changes.ts](../web/src/sync/changes.ts) and how it shows before the server has it in [model.ts](../web/src/sync/model.ts). |
| A tool for the assistant or for agents | It is always for both: a definition in the file of its topic in [internal/tools](../internal/tools/) and its name in [tools.go](../internal/tools/tools.go). [Tools for AI](tools.md#add-or-change-a-tool) has the steps and the few exceptions. |
| A block in the "/" menu | [blocks.ts](../web/src/editor/insert/blocks.ts), then its Markdown in [insert.ts](../web/src/editor/insert/insert.ts). |
| Another kind of block that is drawn | [render.ts](../web/src/editor/render/render.ts) draws it and [widgets.ts](../web/src/editor/preview/widgets.ts) puts it in the note. An [answer](#an-answer-of-the-assistant) and a [PDF](#a-note-as-a-pdf) need a case of their own: [drawAnswer.ts](../web/src/assistant/drawAnswer.ts) and [draw.ts](../web/src/pdf/draw.ts). A block with settings in YAML also has a name in `special` of [source.ts](../web/src/editor/render/source.ts), and a case in `drawBlock` of [renderPart.ts](../web/src/editor/render/renderPart.ts), which draws it for answers and for the previews of collapsed sections. |
| Another layout of a dynamic view | Its name in `layouts` of [viewSettings.ts](../web/src/editor/views/viewSettings.ts), its file, a case in [DynamicView.tsx](../web/src/editor/views/DynamicView.tsx) and a button in [ViewTools.tsx](../web/src/editor/views/ViewTools.tsx). For a PDF, its parts in [prepare.ts](../web/src/pdf/prepare.ts) and [pages.ts](../web/src/pdf/pages.ts). For the assistant, the topic [views](../internal/tools/guide/views.md) and its description in [guide.go](../internal/tools/guide.go). |
| Another type of callout | [callouts.ts](../web/src/editor/marks/callouts.ts). A new look also needs its color, `.callout-…` in [style.css](../web/src/style.css), and an icon in [icons.ts](../web/src/editor/parts/icons.ts). |
| Another type of property | `PropertyType`, how it is read and `encodeValue` in [properties.ts](../web/src/markdown/properties.ts), then `fits` in [propertyRows.ts](../web/src/editor/properties/propertyRows.ts) and its field in [PropertyTable.tsx](../web/src/editor/properties/PropertyTable.tsx). For dynamic views, its field in [ValueEditor.tsx](../web/src/editor/views/ValueEditor.tsx), its look in [RowParts.tsx](../web/src/editor/views/RowParts.tsx) and [ViewTable.tsx](../web/src/editor/views/ViewTable.tsx), its filter in [views.ts](../web/src/editor/views/views.ts) and [viewActions.ts](../web/src/editor/views/viewActions.ts), and `asWritten` in [noteChanges.ts](../web/src/markdown/noteChanges.ts) if its value needs no quotes. |
| Another kind of file | See the [list below](#another-kind-of-file). |
| A keyboard shortcut | Its name and keys in [commands.ts](../web/src/ui/commands.ts), the only list of keys that the owner can change. Then what it does: for the app in [useShortcuts.ts](../web/src/app/useShortcuts.ts), for the text with `commandKeys` of [commandKeys.ts](../web/src/editor/parts/commandKeys.ts) in the folder of its topic, such as [folds.ts](../web/src/editor/folding/folds.ts). Show its keys with `useKeys`, never as text. Fixed keys, such as those for writing, go into a `keymap` and show with `keys()` of [shortcuts.ts](../web/src/ui/shortcuts.ts). |

Then update the [user docs](user-docs.md#when-folio-changes-the-docs-change-with-it) and their pictures, in the same commit.

### Another kind of file

[fileTypes.ts](../web/src/vault/fileTypes.ts) says what a file is by its name, whether a note shows it when it is added (`showsInNote`) and whether it can (`hasPreview`). Text and code are also in [text.go](../internal/vault/text.go). The rest only if the file needs it:

| What | Where |
| --- | --- |
| Its preview in a note | [markup.ts](../web/src/editor/render/markup.ts) and [asset.ts](../web/src/editor/media/asset.ts) |
| Its own page | [Attachment.tsx](../web/src/app/Attachment.tsx) |
| Its view [over the note](#a-file-over-its-note) | `fullKind` in [openFile.ts](../web/src/editor/full/openFile.ts) and a view in [FileView.tsx](../web/src/editor/full/FileView.tsx), which sets `edit` if the assistant can change the file |
| Its earlier versions | [fileVersion.ts](../web/src/editor/files/fileVersion.ts) |
| A PDF of the note | [draw.ts](../web/src/pdf/draw.ts) |
| A picture, on canvases and in the chat | `IsPictureFile` in [canvas.go](../internal/tools/canvas.go) and `hasThumbnail` in [Thumbnail.tsx](../web/src/assistant/Thumbnail.tsx) |
| What the browser may show in place, and as which type | `inlineMedia` in [assets.go](../internal/server/assets.go) |
| What the assistant can read | `readable` in [context.ts](../web/src/assistant/context.ts), [ai/attachments.go](../internal/ai/attachments.go) and [tools/asset.go](../internal/tools/asset.go) |
| A file that mentions other files | `TextPath` in [text.go](../internal/vault/text.go), or `isMarkup` in [named.go](../internal/vault/named.go) if Folio can follow its links. Without it, those files go to the trash |

## Patterns

These are the ways that Folio solves something once. Use them instead of a second solution.

| For | Use |
| --- | --- |
| Anything that an AI can do | One [tool for both sides](tools.md), the assistant and MCP agents. |
| A change to a file, on the server | An operation through the vault store. Nothing else writes to the volume. |
| A change to a file, in the browser | An action of the `Vault` in [sync/types.ts](../web/src/sync/types.ts). It is saved on the device first and sent later, so it works offline. |
| A change to the open note | A CodeMirror transaction, so that it can be undone. Code outside of the editor asks for it through `EditorHandle`. |
| Data between the server and the browser | A Go type. The browser's type is [generated](../tygo.yaml), never written by hand. |
| A request to the server | A function in [web/src/api](../web/src/api/). |
| Positions in a text | UTF-16 units of the exact Markdown, with [internal/offset](../internal/offset/) in Go and [buffer.ts](../web/src/editor/text/buffer.ts) in the editor. |
| Names or texts that can have their accents in another Unicode form | `links.Form` in [form.go](../internal/links/form.go) and `oneForm` in [lib/text.ts](../web/src/lib/text.ts), only to compare them. `links.Fold` and `folded` ignore capitals as well. For a place in the text itself, `links.Written` finds it. See [names and texts in another form](sync.md#names-and-texts-in-another-unicode-form). |
| A folder whose notes have a purpose, such as `Templates` | [noteFolders.ts](../web/src/vault/noteFolders.ts), and [internal/templates](../internal/templates/) for what an AI needs. The notes stay ordinary ones. |
| A dialog, a menu, a field with suggestions, a message, a shortcut | The parts in [web/src/ui](../web/src/ui/). Read what is there before you build one. A `Modal` whose content still has to load takes `waits`, so that it appears in its real height. A dialog that is no `Modal` opens with `openDialog` from [dialogs.ts](../web/src/ui/dialogs.ts), so that messages show above it. A menu opens with `MenuRoot` from [MenuPopup.tsx](../web/src/ui/MenuPopup.tsx), which also has the choice with a check mark, and the rows of a list share the one in [RowMenu.tsx](../web/src/ui/RowMenu.tsx). |
| A field to type in | A plain `input` or `textarea`: [style.css](../web/src/style.css) gives it its line, which has the accent color while someone types. With a sign or a button in it, put the class `field` on the box around all of it. Don't write another border or focus ring for one. |
| Something that shows while the mouse rests | [rest.ts](../web/src/ui/rest.ts). Nothing pops up while someone moves the mouse or types. |
| Something that happens when a finger holds a button | [useHold.ts](../web/src/ui/useHold.ts). It leaves swipes and taps alone. |
| Whether a key belongs to an input method, such as the Enter that takes a Japanese word | [inputMethod.ts](../web/src/ui/inputMethod.ts), in every field where Enter or Escape do something. The linter reports a bare `isComposing`, which is wrong in Safari. |
| The toolbar of a block in the note | [toolbar.ts](../web/src/editor/parts/toolbar.ts). Draw it with `renderNow` from [reactWidget.ts](../web/src/editor/parts/reactWidget.ts): CodeMirror needs its size to place it. The one of a view takes the focus as soon as it is drawn, so it has to be on the page before. |
| A block of the note that opens over the page and goes back | [flight.ts](../web/src/editor/parts/flight.ts). The picture travels from its place in the note and back there, while the page fades. The layout changes at once, and only transforms are animated. |
| A menu or a popover at a mark in the text, such as the icon of a callout | `openAtMark` from [atMark.ts](../web/src/editor/parts/atMark.ts). |
| Something that is under way | An icon with the class `spinner` of [style.css](../web/src/style.css), and words in an element with `role="status"`, so that screen readers say them. |
| A part of the app that is large | `lazyPart` for a component and `loadPart` for other code, in [lazyPart.ts](../web/src/lib/lazyPart.ts), so that it loads when it is needed. Both say what to do when it does not download. |
| Colors, corners, motion | The variables at the top of [style.css](../web/src/style.css), for light and dark. What a script moves takes its timing from [motion.ts](../web/src/ui/motion.ts), which also knows whether the owner wants less motion. |
| A problem that a library solves well | The library. Look into `package.json` and `go.mod` first. |

### Web app folders

A folder of `web/src` may import only from the folders above it in this table. A few folders are also kept apart from one above them: `ui`, for example, makes no requests, and `history`, `navigation` and `assistant` don't know each other; `app` connects them. The list at the top of [oxlint.config.ts](../web/oxlint.config.ts) has the order and these exceptions, and the linter reports anything else. A new folder needs a line there.

| Folder | What belongs there |
| --- | --- |
| [lib](../web/src/lib/) | Small helpers that know nothing about Folio: errors, hashes, downloads, small settings in the browser (`storage.ts`), parts that load later (`lazyPart.ts`). |
| [api](../web/src/api/) | Every request to the server and the types of its bodies. Nothing else builds an `/api` address. |
| [ui](../web/src/ui/) | Reusable interface parts: dialogs, menus, toasts, shortcuts, theme. They import only `lib`. |
| [markdown](../web/src/markdown/) | What Markdown text means, without an editor or a page: grammar, properties, headings, tags, passages. |
| [vault](../web/src/vault/) | Rules about files: paths, addresses, titles, link lookup, name checks, templates, saved prompts, project notes. No requests and no storage. |
| [session](../web/src/session/) | Who is signed in on this device, and the sign-in form. |
| [sync](../web/src/sync/) | The device's copy of the vault: outbox, cache, exchange with the server, local search. `client.ts` ties the parts together. The rest of the app sees only the `Vault` of `types.ts`, and every change to a file goes through its actions. The exception is what a feature keeps about itself on the device, like a chat or a recording that is not a file yet: `getPrivate`, `putPrivate`, `listPrivate` and `dropPrivate` of `storage.ts`. |
| [icons](../web/src/icons/) | Page icons: the picker with emoji and the owner's icons, painting one, and cutting it out. |
| [voice](../web/src/voice/) | Voice notes and dictation: recording, keeping what broke off, the queue of transcripts and where they go in a note, and speech for the fields of the assistant. See [how it works](ai-protocol.md#transcribe-a-recording). |
| [spelling](../web/src/spelling/) | The spell check, without an editor: the languages, the worker with the dictionaries, the dictionaries that the owner uploaded, and the owner's own words. |
| [editor](../web/src/editor/) | An open note, made with CodeMirror. It has a [folder for each topic](#inside-the-editor). |
| [pdf](../web/src/pdf/) | A note as a PDF: all of it drawn once more for paper, the page breaks, the letters, the file. See [how it works](#a-note-as-a-pdf). |
| [tasks](../web/src/tasks/) | Scheduled tasks: the strip above a prompt, the schedule dialog, the list and the cards in the chat. See [how they run](ai-protocol.md#scheduled-tasks). |
| [chats](../web/src/chats/) | The list of all chats in the sidebar, and which chat without a note is open. The chat itself is in [assistant](../web/src/assistant/), and so is the page of one without a note: [OwnChatView.tsx](../web/src/assistant/OwnChatView.tsx). See [how they differ](ai-protocol.md#chats-without-a-note). |
| [memory](../web/src/memory/) | What the assistant remembers about the owner: the lines that a chat shows, and the list in the settings. See [how it works](ai-protocol.md#instructions-and-memory). |
| [history](../web/src/history/), [navigation](../web/src/navigation/), [assistant](../web/src/assistant/) | Versions of a page; file tree, switcher and file dialogs; chat, comments and proposed edits. |
| [settings](../web/src/settings/) | The settings dialog and the choice of AI models. |
| [app](../web/src/app/) | The workspace: layout, page navigation, panels, shortcuts, the service worker. |
| [demo](../web/src/demo/) | The [demo on the website](user-docs.md#the-demo): sample notes, and a stand-in for the server. No other folder imports it. |

Put new code in the first folder of this list that has everything it needs. A test sits beside the file that it tests. Tests of components and hooks run in jsdom and draw them with [ui/testing.tsx](../web/src/ui/testing.tsx).

### Inside the editor

[Editor.tsx](../web/src/editor/Editor.tsx) is the React component around one CodeMirror view. The files beside it put an open note together, and each topic has a folder:

| Folder | What belongs there |
| --- | --- |
| [text](../web/src/editor/text/) | What everything else builds on: the exact text, the syntax tree, places in the text, the kinds of transactions. |
| [parts](../web/src/editor/parts/) | Interface parts that several topics share: toolbars and their menus, icons, React in a widget, dragging, resizing, the frame of a file over the note. |
| [preview](../web/src/editor/preview/) | Live Preview: how each kind of Markdown looks, and what is hidden. |
| [typing](../web/src/editor/typing/) | What typing, deleting, pasting and formatting do to the Markdown. |
| [insert](../web/src/editor/insert/) | The "/" commands, the insert menu, templates. |
| [selection](../web/src/editor/selection/) | Selected blocks, and moving them. |
| [folding](../web/src/editor/folding/) | Collapsible blocks and sections, and the two sizes of long code. |
| [marks](../web/src/editor/marks/) | What belongs to the running text: links, tags, callouts, footnotes, comments, dictated text, spelling. |
| [properties](../web/src/editor/properties/), [tables](../web/src/editor/tables/) | The properties at the top of a note, and tables in it. |
| [render](../web/src/editor/render/) | Blocks that are drawn in place of their Markdown, whatever is in them: the worker, sizes, menus. |
| [equations](../web/src/editor/equations/), [diagrams](../web/src/editor/diagrams/), [charts](../web/src/editor/charts/), [views](../web/src/editor/views/) | One kind of such a block each. |
| [media](../web/src/editor/media/), [files](../web/src/editor/files/) | Pictures, sound, video, PDFs and web pages; text files and CSV tables. |
| [full](../web/src/editor/full/) | Files [over the note](#a-file-over-its-note): the reader for PDFs, and the full view of tables, text files and web pages. |
| [whiteboard](../web/src/editor/whiteboard/), [drawing](../web/src/editor/drawing/) | Canvases, which are files of their own; and pictures that are cropped, turned and drawn on. |
| [testing](../web/src/editor/testing/) | Helpers that several tests share. |

`text` imports from no other folder of the editor, `parts` only from `text`, and no folder from the files beside `Editor.tsx`. Types and tests are free of this. The linter checks it.

To change something, start here:

| To change | Go to |
| --- | --- |
| Which extensions and keys an open note has, and their order | [mount.ts](../web/src/editor/mount.ts) |
| How a kind of Markdown looks in Live Preview | [previewNodes.ts](../web/src/editor/preview/previewNodes.ts) has one function for each kind. [preview.ts](../web/src/editor/preview/preview.ts) keeps the result up to date. |
| What may happen to hidden Markdown when someone types, deletes or pastes | [editingRules.ts](../web/src/editor/typing/editingRules.ts), the list of all rules in their order. A rule is a transaction filter and only sees the edit, never the page. |
| What typed Markdown becomes in Live Preview | [literal.ts](../web/src/editor/typing/literal.ts) first gives each symbol a backslash. [symbols.ts](../web/src/editor/typing/symbols.ts) then says which ones are complete and what they become, and needs no page. [conversion.ts](../web/src/editor/typing/conversion.ts) adds that as a step of its own, so that undo brings back the symbols with their backslashes, and remembers which backslashes Folio wrote. The others keep their symbol as it is. [composition.ts](../web/src/editor/typing/composition.ts) waits until an input method is done, such as a dead key or the keyboard of a phone. |
| How a message to the assistant is formatted while it is written | [message.ts](../web/src/editor/message.ts) gives the field of the chat, [PromptEditor.tsx](../web/src/assistant/PromptEditor.tsx), the same Live Preview, rules and [keys](../web/src/editor/typing/writingKeys.ts) as a note. Only text is formatted there: `inMessage` in [presentation.ts](../web/src/editor/text/presentation.ts) says so to everything that draws or changes tables, pictures, HTML and the like, which stay Markdown. The styles that both share hang on the class `folio-text`. |
| What pasted text becomes | [clipboard.ts](../web/src/editor/typing/clipboard.ts) cleans the HTML and makes Markdown of it with Turndown. [googleDocs.ts](../web/src/editor/typing/googleDocs.ts) comes first for Google Docs, which writes styles where other pages have tags. |
| The pale words after the caret | [nextWords.ts](../web/src/editor/typing/nextWords.ts) says when to ask, shows them and takes them. The app gives it the request with `nextWords` of `EditorProps`. See [how they are made](ai-protocol.md#suggest-the-next-words). |
| What the rest of the app can ask of an open note | `EditorHandle` in [types.ts](../web/src/editor/types.ts), then [editorHandle.ts](../web/src/editor/editorHandle.ts) |
| The language and the buttons of a block of code | [CodeHeader.tsx](../web/src/editor/preview/CodeHeader.tsx) is the menu in its first line. [codeTools.ts](../web/src/editor/preview/codeTools.ts) has the buttons, in a layer over the text, because CodeMirror removes the first line of long code once it is out of sight. The bar that opens long code is in the same layer. |
| What can be collapsed | [sections.ts](../web/src/editor/folding/sections.ts) finds the headings, collapsible blocks and long code. [folds.ts](../web/src/editor/folding/folds.ts) hides their text, opens them for a caret, a search or an edit, and hands what changed to [folds.ts](../web/src/sync/folds.ts) of the sync, which [shares it with all devices](sync.md#collapsed-sections). The caret passes over a collapsed section, but opens long code. [foldMotion.ts](../web/src/editor/folding/foldMotion.ts) shows the change in motion. [sectionPreview.ts](../web/src/editor/folding/sectionPreview.ts) shows what is inside while the mouse rests on the title. |
| A block that is drawn in place of its Markdown | [render.ts](../web/src/editor/render/render.ts) draws it and its tools, [widgets.ts](../web/src/editor/preview/widgets.ts) puts it in the text. |
| The place of a block until it is there | It is as high as the block will be, so that the text below doesn't jump. [drawnSizes.ts](../web/src/sync/drawnSizes.ts) remembers on this device how high each block was. A picture of the vault comes with its size, which the server reads in [internal/picture](../internal/picture/). For the rest, [guessHeight.ts](../web/src/editor/render/guessHeight.ts) says about how high such a block is. After 0.3 seconds, [waiting.css](../web/src/editor/render/waiting.css) shows a gray area with a moving light there. It knows an empty element as one that is still on its way, so what has nothing to show needs something in it. [waiting.ts](../web/src/editor/render/waiting.ts) fades in what one waited for, and brings the block to its real height. |
| Resizing a block | [resizable.ts](../web/src/editor/render/resizable.ts) has the handles, and how each kind of block takes another size. [stops.ts](../web/src/editor/render/stops.ts) lets a drag hold at some widths, and says which of them show as lines. [resize.ts](../web/src/editor/parts/resize.ts) follows the blocks of an open note with their sizes, which [all devices share](sync.md#sizes-of-blocks), and [blockMarks.ts](../web/src/editor/parts/blockMarks.ts) finds the block of a size again. [layout.ts](../web/src/editor/render/layout.ts) sets one as a step to undo, and [applyLayout.ts](../web/src/editor/render/applyLayout.ts) does that for the menu and the assistant. |
| What a selection looks like | The browser highlights text. [selectionTint.ts](../web/src/editor/selection/selectionTint.ts) puts one tint over each block that is selected as a whole. One that is selected alone has a frame instead, if it can have one. Which blocks are selected, [previewRanges.ts](../web/src/editor/preview/previewRanges.ts) says with `take()`. |
| Moving blocks | [moveBlocks.ts](../web/src/editor/selection/moveBlocks.ts) has the rules and needs no page: which lines a selection moves, where they may land, and how they change there. [selectionDrag.ts](../web/src/editor/selection/selectionDrag.ts) has the pointer and the keys. [carry.ts](../web/src/editor/selection/carry.ts) follows the pointer, scrolls near an edge and shows the line at the new place. |
| Dragging pictures, and dropping files into a note | [mediaDrag.ts](../web/src/editor/selection/mediaDrag.ts) finds the place for both, and [mediaMoves.ts](../web/src/editor/selection/mediaMoves.ts) has the rules for the text and needs no page. [room.ts](../web/src/editor/selection/room.ts) shows a pale copy there and moves the rest aside. The note doesn't change before the drop: its lines are only moved with animations that CodeMirror doesn't notice, and [pictureRows.ts](../web/src/editor/selection/pictureRows.ts) measures the pictures as they are without the room, so that nothing jumps back and forth at a border. [fileDrop.ts](../web/src/ui/fileDrop.ts) receives files, also for the chat. |
| Editing a table in place | [tableGrid.ts](../web/src/editor/tables/tableGrid.ts) handles keys and clicks. [tableSession.ts](../web/src/editor/tables/tableSession.ts) keeps what is typed in a cell when the table is drawn again. [tableModel.ts](../web/src/editor/tables/tableModel.ts) changes the Markdown. |
| Text files in a note and on their own page | [vault/fileTypes.ts](../web/src/vault/fileTypes.ts) lists them, like [text.go](../internal/vault/text.go) on the server. [textFile.ts](../web/src/editor/files/textFile.ts) draws one in a note, [linkOrPreview.ts](../web/src/editor/marks/linkOrPreview.ts) switches any file or note between a preview and a link, and [TextPage.tsx](../web/src/app/TextPage.tsx) is its page. [FileTable.tsx](../web/src/editor/files/FileTable.tsx) is the grid for CSV, made with react-data-grid. [csv.ts](../web/src/editor/files/csv.ts) changes single cells in the text of the file and leaves the rest as it is, and [tableFile.ts](../web/src/editor/files/tableFile.ts) saves them and has the undo steps. [codeText.ts](../web/src/editor/files/codeText.ts) colors code in a note, and [FileText.tsx](../web/src/editor/files/FileText.tsx) is CodeMirror for the page and for [the view over the note](#a-file-over-its-note). Whatever a note shows of another file or note has the class `fr-preview`, which draws the line beside it. Only pictures, videos and sounds have none. |
| Editing an equation in place | [equation.ts](../web/src/editor/equations/equation.ts) has the rules that keep its Markdown whole. [equationEditor.ts](../web/src/editor/equations/equationEditor.ts) is the formula field, MathLive, which loads when the first equation is opened. [equationLatex.ts](../web/src/editor/equations/equationLatex.ts) translates between its LaTeX and the note's, and [equationSymbols.ts](../web/src/editor/equations/equationSymbols.ts) lists what the toolbar has. |
| Dynamic views | [viewSettings.ts](../web/src/editor/views/viewSettings.ts) reads the YAML and changes single settings in it, with the help of [yamlSettings.ts](../web/src/editor/parts/yamlSettings.ts), [views.ts](../web/src/editor/views/views.ts) reads the other notes and finds the rows and groups. [drawView.tsx](../web/src/editor/views/drawView.tsx) draws them with React, and lets them slide when they move. Each layout has a file: [ViewTable.tsx](../web/src/editor/views/ViewTable.tsx), [ViewList.tsx](../web/src/editor/views/ViewList.tsx), [ViewBoard.tsx](../web/src/editor/views/ViewBoard.tsx), [ViewCards.tsx](../web/src/editor/views/ViewCards.tsx) and [ViewCalendar.tsx](../web/src/editor/views/ViewCalendar.tsx), whose title opens [MonthPicker.tsx](../web/src/editor/views/MonthPicker.tsx). What can be dragged in them, a card, a note or a column, uses [viewDrag.ts](../web/src/editor/views/viewDrag.ts): it shows in its new place at once, and the others make room. [RowParts.tsx](../web/src/editor/views/RowParts.tsx) is what they show of a row: the link, the checkbox and the values. [viewActions.ts](../web/src/editor/views/viewActions.ts) changes the other notes, with a way to undo, and [noteChanges.ts](../web/src/markdown/noteChanges.ts) finds the value or the checkbox in their text. [openView.ts](../web/src/editor/render/openView.ts) opens the toolbar and writes to the note, [ViewTools.tsx](../web/src/editor/views/ViewTools.tsx) is the toolbar and [ViewToolMenus.tsx](../web/src/editor/views/ViewToolMenus.tsx) has its menus, made of the parts in [ViewMenu.tsx](../web/src/editor/parts/ViewMenu.tsx) and [SettingsTools.tsx](../web/src/editor/parts/SettingsTools.tsx). |
| Charts | [chartSettings.ts](../web/src/editor/charts/chartSettings.ts) reads the YAML and changes single settings in it. [chartData.ts](../web/src/editor/charts/chartData.ts) finds the numbers in the cells and the columns to show. [chartOption.ts](../web/src/editor/charts/chartOption.ts) says what ECharts draws, and [drawChart.ts](../web/src/editor/charts/drawChart.ts) puts it in the note and keeps it up to date with [liveData.ts](../web/src/editor/charts/liveData.ts). [echarts.ts](../web/src/editor/charts/echarts.ts) has the parts of the library, which load with the first chart. [openView.ts](../web/src/editor/render/openView.ts) opens the toolbar, [ChartTools.tsx](../web/src/editor/charts/ChartTools.tsx), as it does for dynamic views. |
| Editing any diagram in place | [openDiagram.ts](../web/src/editor/diagrams/openDiagram.ts) opens it and loads the editor for its kind. [canvasEditor.ts](../web/src/editor/diagrams/canvasEditor.ts) is what these editors share: the place in the note, the toolbar, the full page view and the changes, one after the other. A change is made in the code, drawn and read back, and only then written to the note. It is not written when the note got other code since it was asked for, such as with an undo or a sync. [typedAhead.ts](../web/src/editor/diagrams/typedAhead.ts) keeps what is typed for a new part until that is drawn. |
| Editing a sequence diagram in place | [sequence.ts](../web/src/editor/diagrams/sequence.ts) changes single lines of the Mermaid code. [sequenceEditor.ts](../web/src/editor/diagrams/sequenceEditor.ts) has the actions, the keys and the pointer. [sequenceStage.ts](../web/src/editor/diagrams/sequenceStage.ts) shows Mermaid's own picture with clear parts over it that can be picked, [sequencePicture.ts](../web/src/editor/diagrams/sequencePicture.ts) makes that picture safe, measures it and lets it slide. [sequenceDrag.ts](../web/src/editor/diagrams/sequenceDrag.ts) has the ways to drag. |
| Editing a flowchart in place | [flowchart.ts](../web/src/editor/diagrams/flowchart.ts) changes single parts of the Mermaid code, and knows what can't be changed. [flowLayout.ts](../web/src/editor/diagrams/flowLayout.ts) is the layout for Mermaid that keeps moved boxes in their places. [diagramEditor.ts](../web/src/editor/diagrams/diagramEditor.ts) makes each change in the code. [DiagramCanvas.tsx](../web/src/editor/diagrams/DiagramCanvas.tsx) is the canvas, React Flow, with the images that [flowPicture.ts](../web/src/editor/diagrams/flowPicture.ts) cuts out of Mermaid's drawing. |
| Editing a picture in place | [editPicture.ts](../web/src/editor/drawing/editPicture.ts) opens it and loads the rest. [pictureEditor.ts](../web/src/editor/drawing/pictureEditor.ts) is its place in the note or over the page, and how the edited copy gets into the note. [drawingBoard.ts](../web/src/editor/drawing/drawingBoard.ts) has the marks on a canvas of Fabric.js and the steps to undo, and [pictureLayout.ts](../web/src/editor/drawing/pictureLayout.ts) how the picture is cropped, turned and mirrored. [pictureView.ts](../web/src/editor/drawing/pictureView.ts) says which part is in view, and [zoomGestures.ts](../web/src/editor/drawing/zoomGestures.ts) hears the wheel and two fingers. [colors.ts](../web/src/editor/drawing/colors.ts) has the colors, and keeps the owner's last ones on the device. [pipette.ts](../web/src/editor/drawing/pipette.ts) takes one from the picture, because Safari, Firefox and phones offer no `EyeDropper`. The copy is a new file. [drawingFile.ts](../web/src/editor/drawing/drawingFile.ts) writes the marks, the crop and the ID of the original into it, and [edited.go](../internal/vault/edited.go) reads that ID, so that the original stays as long as the copy is in use. |
| Canvases | [whiteboard.ts](../web/src/editor/whiteboard/whiteboard.ts) is the window in the note, and [insertCanvas.ts](../web/src/editor/whiteboard/insertCanvas.ts) adds a new one. [WhiteboardPage.tsx](../web/src/editor/whiteboard/WhiteboardPage.tsx) opens Excalidraw [over the note](#a-file-over-its-note) without its own interface, and [WhiteboardTools.tsx](../web/src/editor/whiteboard/WhiteboardTools.tsx) is the toolbar. [whiteboardScene.ts](../web/src/editor/whiteboard/whiteboardScene.ts) reads, writes and draws the file. [openAsset.ts](../web/src/sync/openAsset.ts) saves it, and [canvas.go](../internal/merge/canvas.go) merges two versions on the server. |
| What the assistant can do on a canvas | [whiteboardShapes.ts](../web/src/editor/whiteboard/whiteboardShapes.ts) makes its changes, [whiteboardOutline.ts](../web/src/editor/whiteboard/whiteboardOutline.ts) tells it what is there, and [whiteboardAnswer.ts](../web/src/editor/whiteboard/whiteboardAnswer.ts) adds a picture. The tools are in [canvas.go](../internal/tools/canvas.go), and [assistant/canvas.ts](../web/src/assistant/canvas.ts) connects both. |
| Previews while the mouse rests | [rest.ts](../web/src/ui/rest.ts) decides when one shows and when it goes away. Only one that can be scrolled stays while the mouse moves on to it, with `whileOver`. [sourcePreview.ts](../web/src/editor/preview/sourcePreview.ts) uses it for blocks in Source, and [sectionPreview.ts](../web/src/editor/folding/sectionPreview.ts) for collapsed sections. Both have the card of [hoverCard.ts](../web/src/editor/parts/hoverCard.ts). Others are [noteHover.ts](../web/src/editor/marks/noteHover.ts) for links and footnotes, [useReferencePreview.tsx](../web/src/assistant/useReferencePreview.tsx) for the page chat, and [Edits.tsx](../web/src/assistant/Edits.tsx) for what an answer changed, where a click keeps it open. |
| The toolbar of an equation, a diagram, a dynamic view, a chart or a picture | [toolbar.ts](../web/src/editor/parts/toolbar.ts) and [toolbar.css](../web/src/editor/parts/toolbar.css) for its place and look, then [EquationTools.tsx](../web/src/editor/equations/EquationTools.tsx), [DiagramTools.tsx](../web/src/editor/diagrams/DiagramTools.tsx), [SequenceTools.tsx](../web/src/editor/diagrams/SequenceTools.tsx), [ViewTools.tsx](../web/src/editor/views/ViewTools.tsx), [ChartTools.tsx](../web/src/editor/charts/ChartTools.tsx) and [PictureTools.tsx](../web/src/editor/drawing/PictureTools.tsx) |
| Callouts | [markdown/callouts.ts](../web/src/markdown/callouts.ts) tells them from other quotes, [callouts.ts](../web/src/editor/marks/callouts.ts) reads them and lists the types, [calloutEdits.ts](../web/src/editor/marks/calloutEdits.ts) has the rules for typing in a title, and [CalloutMenu.tsx](../web/src/editor/marks/CalloutMenu.tsx) is the list behind the icon. |
| The microphone after dictated text | [vault/dictated.ts](../web/src/vault/dictated.ts) says what it is in the Markdown. [dictatedMark.ts](../web/src/editor/marks/dictatedMark.ts) draws it and has the rules that keep it with its paragraph, and [RecordingPopover.tsx](../web/src/editor/marks/RecordingPopover.tsx) is its player. |
| Footnotes | [markdown/footnotes.ts](../web/src/markdown/footnotes.ts) finds markers and texts, [footnotes.ts](../web/src/editor/marks/footnotes.ts) changes them together, and [footnoteBox.ts](../web/src/editor/marks/footnoteBox.ts) is the box at a number. |
| The insert menu and the "/" commands | [blocks.ts](../web/src/editor/insert/blocks.ts) lists them, [insert.ts](../web/src/editor/insert/insert.ts) writes their Markdown. |
| A place for something that is not written yet | [slot.ts](../web/src/editor/text/slot.ts) keeps it out of the text and moves it along. [pictureSlot.ts](../web/src/editor/media/pictureSlot.ts) and [RecorderSlot.tsx](../web/src/editor/marks/RecorderSlot.tsx) use it. The recorder stands in the line where its words will be. [leftNote.ts](../web/src/editor/text/leftNote.ts) puts something into a note that was left before it came. |
| The spell check | [spelling.ts](../web/src/editor/marks/spelling.ts) finds the words that are language and marks the wrong ones. [SpellingItems.tsx](../web/src/editor/marks/SpellingItems.tsx) has the suggestions in the menu. [spellChecker.ts](../web/src/spelling/spellChecker.ts) asks the worker, where [Hunspell](https://hunspell.github.io) runs as WebAssembly, and remembers its answers. Folio only brings English along: [dictionaries.ts](../web/src/spelling/dictionaries.ts). [readDictionary.ts](../web/src/spelling/readDictionary.ts) reads the files of another language, makes them UTF-8 and tries them out, and [ownDictionaries.ts](../web/src/spelling/ownDictionaries.ts) keeps them on the server and on trusted devices. A dictionary only looks at words in its own script, which [speller.ts](../web/src/spelling/speller.ts) finds out from its words. [useSpelling.ts](../web/src/app/useSpelling.ts) says when the browser checks instead. |
| The player of an audio file | [AudioRow.tsx](../web/src/editor/media/AudioRow.tsx), and [transcription.ts](../web/src/editor/media/transcription.ts) for the line below it that tells how far its words are |
| The HTML of a drawn block | [renderer.worker.ts](../web/src/editor/render/renderer.worker.ts), away from the page and its data. [compile.ts](../web/src/editor/render/compile.ts) gives it one job after the other. Diagrams have a worker of their own, because the first one takes long, and files of the vault need none. [noteSyntax.ts](../web/src/markdown/noteSyntax.ts) has the rules that notes and [answers](#an-answer-of-the-assistant) share, and [markup.ts](../web/src/editor/render/markup.ts) copies only what is allowed onto the page |
| New syntax | [grammar.ts](../web/src/markdown/grammar.ts), and its group in [nodes.ts](../web/src/markdown/nodes.ts). The same rule for answers and drawn blocks is in [noteSyntax.ts](../web/src/markdown/noteSyntax.ts), with cases for both in [noteSyntax.test.ts](../web/src/markdown/noteSyntax.test.ts) |

CodeMirror counts every line break as one character. [buffer.ts](../web/src/editor/text/buffer.ts) keeps the exact text of the file beside it and converts positions. Everything outside the editor uses offsets of the exact text.

A test of an editing rule needs no page: `editorState('- one‸')` from [testState.ts](../web/src/editor/testing/testState.ts) is a note with its caret. [testNote.ts](../web/src/editor/testing/testNote.ts) also draws the blocks, and [testMount.tsx](../web/src/editor/testing/testMount.tsx) opens the whole editor in jsdom. CodeMirror parses a note only for a few milliseconds at a time; [testParser.ts](../web/src/editor/testing/testParser.ts) lifts that limit in every test, so that no result depends on a busy machine. In the app, a command reads the syntax tree with `treeTo()` from [syntax.ts](../web/src/editor/text/syntax.ts), and one of CodeMirror's own runs on `parsedTo()`.

### A file over its note

Every file that can be read or changed at full size opens the same way: a canvas, a PDF, a table, a text file, a web page. The note stays below, and its chat works beside it on the file.

- **The frame** is `FullView` in [fullView.ts](../web/src/editor/parts/fullView.ts). It covers the note, takes the keyboard, leaves with Escape once everything is saved, and goes when another note opens. Only one is open at a time. Its tools stand in the header of the page, so nothing lies over the file: [TopBar.tsx](../web/src/app/TopBar.tsx) names the file behind its note and has the place, and [FullTools.tsx](../web/src/editor/parts/FullTools.tsx) draws them there, with the button back to the note at the end. A search takes the place of the other tools. The many tools of a canvas move into a row below the header where the page is narrow. `coverNote` in [Opening.tsx](../web/src/editor/parts/Opening.tsx) opens it at once, before the file is there. `Opening` stands in for the file until then, or says what is wrong with it.
- **What is in it** sets what others may ask of the view: `find`, `show` to go to a page, some words or a framed detail, `quote` to point at what is selected in the chat, `edit` for a change of the assistant, and `close` to save. With `look` it says what the owner looks at.
- **Who opens it:** [openFile.ts](../web/src/editor/full/openFile.ts), from the button in the note, from a link in the note or its chat, and from a quoted passage. `fullKind` says which files can be opened. [FileView.tsx](../web/src/editor/full/FileView.tsx) has the view of each, and loads with the first one.
- **The assistant** never knows the views. `openFileNow` gives the file and what is selected for a message, and `editOpenFile` is the way to change it. What goes to the server is in the [AI protocol](ai-protocol.md#an-open-file).

A new kind of file needs a case in `fullKind` and a view in `FileView.tsx`, and [some more](#another-kind-of-file).

The reader for PDFs is PDF.js without its interface: [paper.ts](../web/src/editor/full/paper.ts) has the pages, the zoom, the search and the marks, and [PdfView.tsx](../web/src/editor/full/PdfView.tsx) what is around them. Highlights are not kept anywhere of their own. They are the quotes in the note that end with a link to a page of the PDF: [paperQuotes.ts](../web/src/editor/full/paperQuotes.ts) reads and writes them, and [paperWords.ts](../web/src/editor/full/paperWords.ts) finds their words on the page, across lines, hyphens and ligatures. What is marked lies as boxes over each page, in percent of it: the quotes in yellow, and [what the chat points at](ai-protocol.md#what-a-message-points-at) in blue. [boxes.ts](../web/src/editor/parts/boxes.ts) makes one box of the pieces of a line, so that nothing is tinted twice.

### An answer of the assistant

Answers and comments of the assistant show all that a note can, but nothing in them can be edited.

1. [answerMarkdown.ts](../web/src/assistant/answerMarkdown.ts) makes HTML of the text, on the page itself, because it has to be there with every new word. It uses the rules of a note, and also reads the `\(…\)` and `\[…\]` that models write around formulas. While an answer is written, the end of it is often half a link or half a formula. That part shows as the name of the link, or not at all.
2. [drawAnswer.ts](../web/src/assistant/drawAnswer.ts) draws the blocks with the code of the editor. A formula, a chart or a diagram is drawn as soon as all of it is there. Links, pictures and small tools only work once the answer is finished, because a tool call can still replace the text.
3. [growTo.ts](../web/src/assistant/growTo.ts) changes only what is new. Each block has an ID for its content, so a chart is drawn once and selected text stays selected. The finished answer takes over the elements of the growing one.

**A new kind of block needs a case here too.** What can't be drawn shows as its Markdown, never as an error that nobody can correct there.

### A note as a PDF

[exportPdf.ts](../web/src/app/exportPdf.ts) is behind the menu entry: it saves the file or opens the share sheet of a phone. [notePdf.ts](../web/src/pdf/notePdf.ts) makes the file, in this order:

1. [source.ts](../web/src/pdf/source.ts) takes the properties out of the Markdown and names what paper can't show. The [source.ts](../web/src/editor/render/source.ts) of the blocks, which answers use too, takes out the comments, puts the footnotes at the end and gives each chart its table.
2. The renderer worker makes HTML of it, and [draw.ts](../web/src/pdf/draw.ts) draws that out of sight. The blocks are the ones of the editor. `Print` in [markup.ts](../web/src/editor/render/markup.ts) says what is different on paper, and `wait` in [viewActions.ts](../web/src/editor/views/viewActions.ts) tells a view that all of it must show at once. **A new kind of block needs a case here.** Without one, its Markdown shows as code.
3. [prepare.ts](../web/src/pdf/prepare.ts) changes a copy of the page into what a PDF can have: links to this Folio become text, controls go, and drawings become pictures. [paper.css](../web/src/pdf/paper.css) has the look.
4. [pages.ts](../web/src/pdf/pages.ts) moves down what would be cut at the end of a page, and repeats the head of a table.
5. [dompdf.js](https://github.com/lmn1919/dompdf.js) reads where everything is on the page, and its WebAssembly makes the file in [pdfMaker.worker.ts](../web/src/pdf/pdfMaker.worker.ts). Its own page breaks are off, because they cut pictures and leave gaps.

The fonts Inter and JetBrains Mono come with Folio, so a PDF looks the same from every device. They have Latin, Greek and Cyrillic letters. [letters.ts](../web/src/pdf/letters.ts) takes all others, such as Japanese or emoji, from the device: it draws them as pictures and puts the same text over them unseen, so that it can be selected and found.

Look at the file itself after a change, also one from a phone: Safari and Chrome enlarge the text of wide pages there unless the styles forbid it.

## Ownership of data

Paths below are relative to `DATA_DIR` (`data` in a native checkout, `/data` in the image).

| Location | Contents | Recovery implications |
| --- | --- | --- |
| `vault/` | Ordinary UTF-8 `.md` files, attachment bytes and directories. | Current portable content. Editing with another program is possible; concurrent direct writes can race Folio. |
| `vault/.workspace/manifest.json` | Versioned entries with IDs, paths and kinds, including empty directories. | A fresh import can restore identity. Paths alone cannot reconstruct old URLs after a move. |
| `vault/.workspace/threads/{id}.json` | Passage anchors, status and ordered messages. | Portable and **included in Git** unless excluded. Do not store private page chat here. |
| `vault/.git/` | Grouped checkpoints on a local branch. | Not an operation log. Multiple revisions can fall between commits. |
| `state/app.sqlite` and SQLite sidecars | Owner, device tokens and sessions, operations, receipts, revisions, paths, pending journal, private page conversations with copies of the pictures in them, completed run IDs, runs that go on after a restart, changes of the assistant that wait to be saved, its instructions, memory and model settings, the words and dictionaries that the owner added to the spell check, the sizes of blocks, what is collapsed in notes, the devices that get notifications, which scheduled tasks are on and how their last run went, and Git approval state when enabled. | Private. Page conversations are in `ai_turns`, **not** a directory of transcript files. Back up SQLite consistently with the other directories. |
| `state/lock` | Empty. The server that has the vault open holds a lock on it. | A second server on the same volume waits ten seconds and stops. Some network file systems have no locks: keep to one writer there yourself. |
| `cache/pdf/` | [PDFium](ai-protocol.md#pdfs) as machine code for this computer. | Folio makes it again when it is gone. No backup needs it. |
| `recovery/blobs/` | Content-addressed bytes of saved versions, bases and alternatives. | References from the journal and history depend on these blobs. Do not prune them by age or Git reachability. |
| Browser profile | UI preferences, app shell, and on trusted browsers the sizes of blocks, what is collapsed and the IndexedDB catalog, pins, documents, outbox, blobs and private assistant cache. | Only the profile can contain a not-yet-uploaded draft. A server backup cannot recover it. |

Current Markdown is readable without SQLite. The server also holds loaded heads and reference indexes in memory; server text search uses adjacent character pairs to skip unlikely ASCII candidates before matching immutable snapshots. Canceled HTTP requests stop the scan between notes. Unicode content retains full matching. For a note that is not in NFC, the index also keeps [that form](sync.md#names-and-texts-in-another-unicode-form) of its text. Plan memory for the working set, concurrent uploads and model requests. A very large vault is not equivalent to a directory of lazily opened files.

## Lifecycle and invariants

1. Startup opens the vault roots, initializes SQLite in WAL mode, loads the latest revision heads and finishes an interrupted batch before reconciling the directory. With no history, it reads portable metadata if present and assigns IDs to other visible entries. Do not edit the manifest to force a rename on an existing installation.
2. The store serves reads and serializes mutations. The file ID stays stable; an entity revision, a global change cursor and an operation ID serve different purposes. A move may also change other notes' links. The [sync guide](sync.md) explains durability, conflict rules and replay.
3. Store events invalidate browser state and schedule Git work. An invalidation is not a save receipt. The browser pulls missing changes. A failed push does not roll back accepted edits.
4. Shutdown cancels active request contexts, allows a bounded HTTP drain and attempts a final Git checkpoint. Leave the configured stop grace period in place. A deadline is not a guarantee of remote delivery.

Each file that keeps something in SQLite makes its own tables when the server starts: search for `CREATE TABLE`. Those of the vault are in [store.go](../internal/vault/store.go), and IndexedDB is in [storage.ts](../web/src/sync/storage.ts). There is no standalone migration command. Back up before upgrades. Changes to these formats must preserve pending journal entries, outbox operations, old bases and stable IDs.

`vault_schema` holds the version of the vault tables. When an older binary could no longer use them, or something has to be done to existing rows once, raise `schemaVersion` in [upgrade.go](../internal/vault/upgrade.go) and do the work in `upgrade`, in the same transaction. A binary refuses to open a volume with a higher version than its own, before it changes anything. Versions before this check exist, so they still open a newer volume.
