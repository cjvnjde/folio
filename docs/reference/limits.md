---
title: Limits
description: The largest notes, files, pictures and diagrams that Folio can handle, and what it doesn't do.
---

## Size

| What | Limit |
| --- | --- |
| A note | 4 MiB of text |
| A file | 64 MiB. [`UPLOAD_LIMIT_MIB`](settings.md#files) allows up to 512 MiB |
| A file that the assistant [saves from the web](../ai/research.md#save-files-and-pages) | 64 MiB, or `UPLOAD_LIMIT_MIB` if that is less |
| A [voice note](../write/voice-notes.md) | About 2 hours, or as much as fits in a file. Then it stops and is saved |
| A picture that shows in the note | 32 MiB as PNG, JPEG, GIF, WebP or AVIF, and 768 KiB as SVG |
| A PDF that shows in the note | 64 MiB |
| [Interactive HTML](../write/interactive-html.md), in a file or a block | 2 MiB |
| A [CSV, text or code file](../write/text-files.md) that shows in the note | 4 MiB. Of text and code, the note shows the first 1,000 lines or 100,000 characters |
| A [sheet](../write/sheets.md) | A file of 4 MiB. The note shows the first 60 rows and 40 columns of a tab, and a PDF the first 1,000 rows |
| A table, or other HTML in the text | 64,000 characters |
| A [chart](../write/charts.md) | A table of 64,000 characters or 16,000 cells, and the first 500 labels |
| A diagram | 24,000 characters, 300 boxes and 400 arrows |
| An equation | 4,096 characters |
| A note inside a note | 128,000 characters, up to four levels deep |
| [Export as PDF](../organize/export.md#export-as-pdf) | The whole note. Of a CSV, text or code file, the first 1,000 lines |

What is larger still works as a file. It shows as source or as a link instead of a preview.

## AI

| What | Limit |
| --- | --- |
| A picture that the chat can see | PNG, JPEG, GIF or WebP. Above 2 MiB it is scaled down, up to 64 MiB and 33 megapixels |
| Pictures that the chat has in view | 20 MiB in one chat. Then it forgets the oldest ones, and can look at them again |
| Pictures that the chat makes for one message | 4 |
| A text file that the chat reads | As long as a file may be. It reads a long one in parts, and changes files of up to 4 MiB |
| Files and folders that you mention in one message | 6 |
| Things that you [point to](../ai/chat.md#point-to-something) in one message | 16, with 24 KB of words |
| What the chat looks up for one question | No limit. In long work, it forgets the pages that it read first and keeps its notes about them |
| Audio that becomes text | As long as a file may be. It is sent in parts of about 10 minutes, or 24 MiB |
| A PDF that the chat reads, in your vault or on the web | 64 MiB |
| A Word, Excel, PowerPoint, EPUB or Jupyter file that the chat reads, in your vault or on the web | 64 MiB, with up to 64 MiB unpacked and 16 MiB of text. In a larger spreadsheet it can read one sheet, or a part of it |
| A file that the chat reads in a [ZIP](../ai/files.md#work-with-a-zip-file), or copies out of it | 64 MiB unpacked, or `UPLOAD_LIMIT_MIB`. ZIP files with a password can't be read |
| [Searches for papers](../ai/set-up.md#search-for-papers) | About 100 a day without a key, and then a simpler index |
| One question | No limit of time, and [1,000 calls to the provider](../ai/set-up.md#limit-how-long-the-assistant-works) |
| A [question that the chat asks you](../ai/chat.md#when-it-asks-you) | It waits without a limit of time |
| An answer that failed | You can continue it for 7 days |
| Changes that an answer [keeps to compare](../ai/chat.md#see-what-it-did) | 512 KiB of text. For larger ones, use the version history |
| Questions at the same time | 16 |
| Your [instructions](../ai/memory.md) for the assistant | 4,000 characters |
| Its [memory](../ai/memory.md#longer-things) | 200 lines of 300 characters, each with up to 4,000 characters of details |
| [Project notes](../ai/projects.md) that a chat gets by itself | 8 KB of each and 24 KB of all, the closest ones first. The assistant can read the rest |
| [Instructions of a note](../ai/projects.md#instructions-for-one-note) that a chat gets by itself | 8 KB. The assistant can read the rest |
| [Skills](../ai/skills.md) | Up to 64 descriptions (8 KiB) in scope per chat; up to 16 skills invoked with `/` per message (16 KiB each, 32 KiB together) |
| [Automations](../ai/scheduled-tasks.md#costs-and-limits) | At least 15 minutes between two runs, and 2 runs at the same time |
| [Python sandbox](../install/docker.md#python-sandbox-for-data-analysis) (when enabled) | 30 seconds per run, up to 16 input files (16 MiB total), 16 KiB stdout/stderr, up to 4 PNG/JPEG plots and 4 CSV/TSV/JSON/TXT output files |

In a long note, the assistant searches for the part that it needs. Name a heading or select a passage to help it. [MCP servers](../ai/mcp-servers.md#limits) have limits of their own.

## What Folio doesn't do

- **Several people.** There is one owner, and nobody else can sign in.
- **Public pages.** You can't share a note with a link. Send it [as a PDF](../organize/export.md#export-as-pdf) instead.
- **Encryption of notes.** Use an encrypted disk on the server and your devices.
- **Plugins** of other apps, such as Obsidian.
- **A web address with a path**, such as `example.org/notes`. Use a domain of its own, or a subdomain.
