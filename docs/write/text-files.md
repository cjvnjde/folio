---
title: CSV, text and code files
description: Show CSV files as tables and JSON, YAML, text and code with colors in a Folio note, or as a link, and edit them there or as large as the page.
---

Drop a file into a note, or type `/attach` to choose one. The note shows what is in it, over the full width of the text. A line at its left side tells it apart from the words of the note:

```markdown
![Trails](assets/trails.csv)
```

Rest the mouse on it, or tap it, to see its buttons:

| Button | What it does |
| --- | --- |
| **Show as link** | Shows [a link](#preview-or-link) instead |
| **Expand table** or **Expand file** | Opens the file over the note, with room for all of it, and [the chat for questions and changes](../ai/files.md) |
| **Download** | Saves a copy |

## Preview or link

A file can show what is in it, or be a link in the text:

- **To a link:** choose **Show as link** in the buttons of the preview.
- **To a preview:** put the caret in the link and choose **Show preview**. If the link is part of a sentence, the sentence stays and the preview goes below it.

The Markdown differs only in the exclamation mark: `![Trails](assets/trails.csv)` is a preview, and `[Trails](assets/trails.csv)` is a link. <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> undoes the change.

This works for all files that a note can show, and for [other notes](links-and-tags.md#show-a-note-in-another-note). For a picture or a video, right-click it to find **Show as link**. For a sound, it is in the menu <kbd>⋯</kbd>.

## Tables

A `.csv` or `.tsv` file shows as a table. You can change it in the note and when it is open. The first row has the names of the columns, and stays in view when you scroll.

![A note with a CSV file that shows as a table, with one cell open for editing](../images/file-table.webp)

| To | Do this |
| --- | --- |
| Change a cell | Click it and type |
| Go to the next cell, or the one below | <kbd>Tab</kbd> or <kbd>Enter</kbd>. <kbd>Tab</kbd> in the last cell adds a row |
| Leave a cell as it was | <kbd>Escape</kbd>. Then the arrow keys go from cell to cell |
| Fill many cells at once | Copy cells in a spreadsheet and paste them into the first cell. The table grows if it has to |
| Rename a column | Click its name and type |
| Add, move or delete a row or column | Click the number of the row, or the arrow beside the name of the column |
| Make a column wider | Drag its border |
| Undo | <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> |

Folio changes only what you edit. The separator, the quotes and all other rows stay as they are in the file, so other programs can go on using it. Only if a change would leave a file whose columns are not clear any more, such as a single column of prices like `1,50`, these values get quotes.

## Text and code

Plain text, subtitles (`.srt` and `.vtt`), bibliography and reference files (`.bib`, `.ris`, `.csl`, `.org`), JSON, YAML, TOML, XML, CSS, SQL, scripts and the files of most programming languages open in Folio, most of them with colors. In a note you can read and copy them. To change one, choose **Expand file** and type, or open it [on a page of its own](../ai/files.md#open-a-file). It is saved by itself.

A note shows the first 1,000 lines of a long file, or fewer if they are very long.

To write a few lines of code in the note itself, use a [code block](formatting.md#code) instead.

## On several devices

You can change the same file on two devices, also offline. Folio puts both changes together like in a [note](../devices/offline.md#two-devices-one-note), and the [version history](../organize/version-history.md#pictures-tables-and-other-files) shows the earlier versions.

## Let AI change a file

Ask the [assistant](../ai/chat.md) “Add a column with the walking time to trails.csv”, or “Set the port in config.yaml to 8080”. [With the file open](../ai/files.md), you can point to a cell or a line and say “Change this to 57”. [Connected agents](../agents/tools.md#change-notes-and-files) can do the same.

## What has no preview

A file over 4 MiB shows only its name and size. A file with another kind of text than UTF-8, which some older programs write, shows a message instead. You can still download both.
