---
title: Bring your notes
description: Import an Obsidian vault or any folder of Markdown files into Folio, with attachments, links and tags.
---

Folio works with ordinary folders of Markdown files. An Obsidian vault is one, and so is an export from many other apps.

> [!WARNING]
> Import a **copy** of your notes, and keep the original until you have checked the result.

## A few notes

Drag `.md` files into the text of an open note. Each one becomes a note next to the open one, and other files become attachments.

## A whole folder, with Docker

Do this **before the first start**, while the volume is still empty. Set `IMPORT_DIR` to the full path of your copy:

```bash
IMPORT_DIR=/home/me/notes-copy
docker compose run --rm --no-deps -v "$IMPORT_DIR:/import:ro" \
  --entrypoint sh workspace -ec 'test ! -e /data/state/app.sqlite; mkdir -p /data/vault; test -z "$(ls -A /data/vault)"; cp -R /import/. /data/vault/'
docker compose up -d
```

The command stops without a change if Folio has notes already.

## A whole folder, without Docker

Stop Folio and copy the contents of your folder to `data/vault`. The notes go right into `vault`, not into another folder in there. Then start Folio.

## What works

| From Obsidian or Markdown | In Folio |
| --- | --- |
| `[[Links]]`, `![[embeds]]`, `[Markdown links](note.md)` | Work, and follow a file when you move it |
| `#tags` and properties | Work |
| Callouts, footnotes, `$math$`, Mermaid | Work |
| Pictures, PDFs, audio and video | Shown in the note |
| CSV, text and code files | [Shown in the note](../write/text-files.md), and can be changed |
| `.excalidraw` files | Open as [canvases](../write/canvases.md) |
| Plugins, themes and the `.obsidian` folder | Not used |

## What to check before

- Notes are at most 4 MiB, and saved as UTF-8.
- Names have no colon, backslash or leading dot. Hidden files are skipped.
- **Attachments need a link.** Once a day, Folio moves files that no note mentions [to the trash](../organize/files-and-search.md#files-that-no-note-mentions), and it deletes them 30 days later. Link the files that you want to keep, or leave them out. For a paper in LaTeX, a link to its main file is enough.
- Don't copy a `.git` folder from someone that you don't trust. Leave out your own too if it has hidden files in it, such as `.gitignore`, and you want to [keep the notes in a Git repository](../maintain/git.md). Folio begins a new record.
