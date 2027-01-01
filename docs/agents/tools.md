---
title: Tools for agents
description: Reference of all MCP tools of Folio for reading, writing, commenting, canvases, sheets, files and maintenance, with their fields and scopes.
---

These are the tools that a [connected agent](connect.md) has. You don't have to know them to use one. They help you to write instructions, or a client of your own. `tools/list` returns the exact schemas.

## Basics

- **`id`** can be the ID of an entry, its path from the top of the vault, or a copied Folio link.
- **Positions** in notes, such as `from` and `nextFrom`, count UTF-16 units of the Markdown, from zero. In files and web pages, `offset` is for the next part, and you only pass it on.
- **Long lists** come in parts of up to 100. Send `nextOffset` back as `offset` for more.
- A `?` marks a field that you can leave out.

### Changes

Each tool that changes notes, files or comments also needs:

- `expectedRevision`: the revision of the entry that the agent last saw, or `0` for a new one. If the entry changed since, the answer is `stale_revision`. Read it again and use a new key.
- `idempotencyKey`: any unique text. If an answer gets lost, the same call with the same key is safe.

## Find and read

These need `read`. `guide` and `help` work with every grant.

| Tool | Fields | Returns |
| --- | --- | --- |
| `guide` | `topic?` | How to work with Folio. Without a topic: what Folio adds to Markdown. An agent should read that once before it writes. `canvas` is about drawing, `sheets` about spreadsheets, `widgets` about interactive HTML, `comments` about working with comments, `views` about lists, boards and calendars of other notes, `charts` about charts of a table, `schedule` about automations, `skills` about creating and editing skills, `research` about finding and checking sources, `icons` about icons of notes, and `collapse` about collapsing sections |
| `help` | `page?` | These docs, for questions about how to use Folio or set it up. Without a page: the list of pages |
| `list` | `folder?, offset?` | Folders, notes and files, or what is in a [ZIP](#zip-files) |
| `lookup` | `path` | One entry with its ID and revision |
| `search` | `query?, tag?, folder?, semantic?, offset?` | Notes, indexed PDFs and documents (`.docx`, `.xlsx`, `.pptx`, `.epub`, `.ipynb`), files and folders ranked by relevance, or notes with the tag. Except in a Word file, a hit has the `page` that `read_asset` takes. Set `semantic: true` to append related hits by meaning when configured |
| `grep` | `pattern, path?, flags?, offset?` | Lines that match a regular expression, in one file, a folder, everything or a web page. See [Search with grep](#search-with-grep) |
| `list_tags` | `folder?, offset?` | Tags and how many notes have each |
| `list_templates` | `offset?` | [Templates](../write/templates.md) with their blanks |
| `fill_template` | `path, template?, now?` | The text for a new note at `path`. Pass it to `create_note` |
| `use_skill` | `name?` | Loads a [skill](../ai/skills.md) from `Skills/` with its companion files, or lists available skills when `name` is omitted |
| `read` | `id, from?, to?, fromLine?, toLine?, lines?, revision?` | The Markdown, or a part (by UTF-16 `from`/`to` or 1-based `fromLine`/`toLine`) or an older version of it. Set `lines: true` to prefix lines with `line#hash|` anchors for `patch_note` |
| `outline` | `id, offset?` | Headings (with `line` and `endLine`) and [collapsible blocks](../write/formatting.md#collapsible-text), and which of them are `collapsed` |
| `backlinks` | `id, offset?` | Notes that link here |
| `outbound_links` | `id, offset?` | What the note links to |
| `read_asset` | `id, offset?, expectedRevision?, revision?, lines?, page?, find?, show?, sheet?, range?, formulas?, raw?` | A file, or an older version of it. Pictures also come as an image that the model can see. A [PDF or document](#pdfs-and-documents) (`.docx`, `.xlsx`, `.pptx`, `.epub`, `.ipynb`) comes as text, a [sheet](#sheets) with what its formulas give, and a [ZIP](#zip-files) as a list of its files. For text files, `lines: true` tags lines with `line#hash|` anchors |
| `read_canvas` | `id, offset?` | The shapes of a canvas, and a picture of it |
| `list_threads` | `id, threadId?, offset?` | Comments |
| `history` | `id, before?, limit?` | Versions, with the text of notes and text files |
| `list_trash` | `folder?, offset?` | Deleted entries |

With the scope `web`:

| Tool | Fields | Returns |
| --- | --- | --- |
| `open_url` | `url`, `offset?`, `fresh?`, `page?`, `find?`, `show?` | A public page as Markdown, with its title, date, main `picture`, links and pictures. A long page comes in parts: pass `nextOffset` as `offset` to read on. A page that was opened in the last 15 minutes comes from a copy, and `read` says from when. `fresh` loads it again. A picture is shown to the agent, a [PDF or document](#pdfs-and-documents) comes as text, and a YouTube video as its captions with times. For captions in another language, add `&lang=de` to its address |
| `search_papers` | `query?`, `citing?`, `citedBy?`, `sinceYear?`, `page?` | Up to ten scientific papers a page, with abstract, citations, optional TLDR, and up to four `free` copies (arXiv HTML-first). `citing` finds papers that cite one, `citedBy` those it cites. Name it by URL, DOI or arXiv number. Hidden when disabled in Settings or with `AI_SEARCH_URL=off` |
| `web_search` | `query`, `since?`, `page?` | Up to ten results a page. `since` is `day`, `week`, `month` or `year`. Available when an external search backend (Brave, SearXNG, Tavily, or Exa) is configured |

### PDFs and documents

`read_asset` and `open_url` return a PDF as text, with `[Page 3]` before each page, its number of `pages`, and `nextOffset` if there is more. `page` starts at a page, `find` returns matching excerpts with their pages (`nextPage` for more), and `show`, such as `[3, 4]`, returns up to four pages as pictures instead: for figures, tables, formulas and scans.

The same tools also read Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), EPUB (`.epub`) and Jupyter notebooks (`.ipynb`) as clean Markdown in parts (`nextOffset`). `find` returns up to 20 excerpts, each with the `offset` to read on from; for more, send its `nextOffset` as `offset` with the same `find`. `page` jumps to a slide (`.pptx`), chapter (`.epub`), sheet (`.xlsx`) or cell (`.ipynb`). For `.xlsx`, `read_asset` lists `sheets` and accepts `sheet` (name or 1-based index), `range` (A1 notation, such as `A1:F50` or `'Lab Data'!A1:D20`) and `formulas: true`, which also adds the numbers of the rows and the letters of the columns. Send the same ones again with a `nextOffset`. `raw` of `read_asset` returns the bytes in Base64.

### ZIP files

A ZIP works like a folder for `list`, `read`, `read_asset` and `grep`: `assets/Export.zip/Day 1/map.png` is a file in it. A ZIP in a ZIP works too. `raw` of `read_asset` returns the bytes of the ZIP itself.

Nothing in a ZIP can be changed, linked or shown in a note. `duplicate_file` copies one file out of it, to the `path` that you give. For a note, `linksIntoZip` in the answer lists its links that led to other files of the ZIP, each with the `link` as the note has it and the `file`. Copy those files too, and correct the links with `patch_note`. Any other tool answers with `in_zip`.

### Search with grep

`grep` works like [ripgrep](https://github.com/BurntSushi/ripgrep), so an agent can write what it would write on a command line:

```json
{"pattern": "pull(ed|ing)? .*strings", "path": "Films", "flags": "-i -C 2 -g '*.srt'"}
```

- **`path`** is a file, a folder or a web address, and without it the whole workspace. A web address needs the scope `web`.
- **`pattern`** is a regular expression with Unicode letters, lookaround and backreferences. `ü` also finds a `u` with a separate mark.
- **`flags`** can be `-i`, `-S`, `-w`, `-x`, `-F`, `-v`, `-U`, `--multiline-dotall`, `-o`, `-l`, `-c`, `--count-matches`, `-m`, `-A`, `-B`, `-C`, `-g` and `-t`. They mean the same as in ripgrep.

It searches notes, text files, PDFs and documents (`.docx`, `.xlsx`, `.pptx`, `.epub`, `.ipynb`). In a folder, PDFs and rich documents take time, so they need a glob such as `-g '*.pdf'` or `-g '*.docx'`, and `pdfsNotSearched` / `documentsNotSearched` say how many were left out. In the answer, `905:` stands before a line that matches, and `904-` before one around it. Each match has its place for the tool that reads on from there: `from` for `read`, `offset` for `read_asset` and `open_url`, or `page` for a PDF, where a page counts as one line.

## Change notes and files

These need `write`. Missing folders are created.

| Tool | Fields | What it does |
| --- | --- | --- |
| `create_folder` | `path` | Creates a folder |
| `create_note` | `path, text` | Creates a note. The path ends in `.md` |
| `patch_note` | `id, edits` | Replaces or inserts parts of a note or a [CSV, text or code file](../write/text-files.md) atomically. Target each edit by `expectedText` (with `from?` for repeats; plain quotes/dashes match printed ones and untouched marks stay), by line anchors `start` (`end?` for a range) to replace/delete lines, or by `after` (`"0"` for top) to insert lines after an anchor from `read` or `read_asset` with `lines: true`. `start` + `expectedText` scopes an inline match to those lines. An anchor from before an earlier edit may no longer fit: the error then has the lines around it with their new anchors. `replacement` is the new text or `""` to delete |
| `write_note` | `id, text` | Replaces the whole text |
| `move_entry` | `id, path` | Moves or renames, and corrects links |
| `set_icon` | `id`, and `emoji`, `image` with `cutOut?`, or `remove` | Changes [the icon of a note](../write/first-note.md#give-the-note-an-icon). An emoji becomes the start of the file name. `image` is the `id` or path of a picture in the workspace, and `cutOut` makes its plain background transparent. Needs `read` too |
| `fold_sections` | `id, state, sections?, level?, from?` | Collapses or opens headings and [collapsible blocks](../write/formatting.md#collapsible-text), on all devices. `state` is `collapsed` or `open`. `sections` has their titles, and without it all of them change. `level` takes only headings of one level, and `from` is for a title that is there more than once. The text and its revision stay the same. Needs `read` too |
| `resize_block` | `id, expectedText, from?, width?, height?, widthScale?, heightScale?, fullWidth?, equalColumns?, columnWidths?, reset?` | Changes how large a picture, table, diagram, view, embed, HTML preview or formula is shown, on all devices. The Markdown and its revision stay the same |
| `duplicate_file` | `sourceId, path, sourceRevision?` | Copies a note or file, also [out of a ZIP](#zip-files). Needs `read` too |
| `upload_asset` | `path, dataBase64, id?, totalBytes?, sha256?, offset?` | Adds a file, or replaces the one with this `id`, which keeps its path. A `.md` file becomes a note. Agents learn that attachments belong into `assets` next to the note, or into your [`ATTACHMENT_FOLDER`](../reference/settings.md) |
| `download` | `url, path?, note?` | Saves a picture, a sound, a PDF, a document (`.docx`, `.xlsx`, `.pptx`, `.epub`, `.ipynb`) or a text file from the public web, such as subtitles. A web page becomes a note with its text and its address, and so does a YouTube video with its captions, or a file with subtitles if `path` ends in `.srt` or `.vtt`. `path` can be a folder with `/` at the end. Without a folder, a file goes to the attachments of `note`, and a page next to it. Without `note`, they go to `assets` and to the top of the vault. The answer has `truncated` if a very long page was cut. Needs `web` too |
| `import_asset` | `source, path` | Adds a file from [the import folder](connect.md#let-it-import-files). Only on the same machine |
| `attach_file` | `id, fileId, after?, top?, embed?` | Links a file in a note |
| `edit_canvas` | `id`, or `name` and `note`; `add?, change?, remove?` | Draws. See [Canvases](#canvases). Needs `read` too |
| `edit_sheet` | `id`, or `name` and `note`; `tabs?, names?` | Changes cells, formulas and formatting of a sheet, or makes a new one. See [Sheets](#sheets). Needs `read` too |
| `trash` | `id, recursive?` | Moves to the trash. A folder with something in it needs `recursive: true` |
| `restore` | `id` | Brings it back |
| `restore_version` | `id, revision` | Goes back to an older version |

## Comments

These need `comment`.

| Tool | Fields | What it does |
| --- | --- | --- |
| `create_thread` | `id, quote, text, from?` | Comments on an exact piece of Markdown |
| `reply` | `id, threadId, text` | Answers |
| `resolve`, `reopen`, `delete_thread` | `id, threadId` | Closes, opens or deletes a comment |
| `reanchor_thread` | `id, threadId, quote, from?` | Moves a comment to another text |

## Whole vault

These need a grant without a folder.

| Tool | Scope | What it does |
| --- | --- | --- |
| `clear_trash` | `read` and `purge` | Deletes the trash for good. Needs `confirm: true` and the `cursor` of `list_trash` as `expectedCursor` |
| `git_status` | `git` | Says how the Git copy is doing, and what it leaves out |
| `git_sync` | `git` | Syncs now. The first push needs `confirm: true`, after a call without it has shown what would go. So does the first one to another address or branch |
| `list_ai_logs` | `logs` | Recent AI provider HTTP calls (when **Log AI calls** is on): `limit`, `beforeId`, `requestId`, `conversationId`, `kind`, `provider`, `model`, `status`, `errorsOnly`, `search` |
| `read_ai_log` | `logs` | One logged AI call by `id` (redacted headers, bodies): `part` (`all`, `request`, `response`), `offset`, `limit` |

## Canvases

Only the app can draw. `read_canvas` and `edit_canvas` therefore need **Folio open in a browser**, on any device. Without one, they return `no_browser`. An agent gets a picture of the result, so it can correct its work.

## Sheets

`read_asset` shows a [sheet](../write/sheets.md) as the file has it, together with what each formula gives. `sheet` chooses the tab, and `range` a part of it, such as `A1:F50`.

`edit_sheet` takes only what changes, by the name of the tab: `cells`, `looks` for the formatting, `links`, `columns`, `rows`, `insert`, `delete` and more. `names` gives places a name for formulas. The guide `sheets` has the whole format. The server calculates, so no browser is needed, and the answer has the `results` of what changed, the `errors` of formulas that don't work, and in `replaced` what was in the cells before.

## Large files

`upload_asset` takes up to 4 MiB in one call. For more, send parts with the same key, the full `totalBytes` and the `sha256` of the whole file. Continue at the `nextOffset` that comes back.

## Mentions

Notes and files are MCP resources too, with addresses such as `folio://vault/Notes/My%20note.md`. In Claude Code, type `@` to mention one.

## Commands

Your [skills](../ai/skills.md) are MCP prompts too, which many clients show as commands. In Claude Code, type `/` and a part of the name. Any blanks are arguments. This needs `read`.

## Errors

Each error has a `code`, and a `message` that says what is wrong. These come up most:

| Code | What to do |
| --- | --- |
| `stale_revision` | Read the entry again, and use a new key |
| `text_mismatch` | The text or line anchor doesn't match, or appears more than once. Use `matches`, `closest`, `movedTo`, or `nearby` in the error to fix it |
| `not_found` | The entry doesn't exist, or is outside of the folder of the grant |
| `exists` | The path is taken. Choose another one |
| `invalid_destination` | Nothing can be put at this path. The message says why |
| `folder_not_empty` | Send `recursive: true` if the content should go to the trash too |
| `mutation_rejected` | Folio did nothing. Often a link in a note outside of the folder of the grant would have to change |
| `insufficient_scope` | The grant doesn't allow it |
| `idempotency_conflict` | The key was used for another change. Use a new one |
| `no_browser` | Open Folio in a browser |
| `unavailable` | Try again with the same key |
