---
title: CSV, text and code files
description: Show CSV files as tables and JSON, YAML, text and code with colors in a Folio note, and edit them there or on a page of their own.
---

Drop a file into a note, or type `/attach` to choose one. The note shows what is in it, over the full width of the text:

```markdown
![Trails](assets/trails.csv)
```

**Open original** opens the file on a page of its own. There is room for all of it, and **Download** saves a copy.

## Tables

A `.csv` or `.tsv` file shows as a table. You can change it in the note and on its own page. The first row has the names of the columns, and stays in view when you scroll.

![A note with a CSV file that shows as a table, with one cell open for editing](../images/file-table.webp)

| To | Do this |
| --- | --- |
| Change a cell | Click it and type |
| Go to the next cell, or the one below | <kbd>Tab</kbd> or <kbd>Enter</kbd>. <kbd>Tab</kbd> in the last cell adds a row |
| Leave a cell as it was | <kbd>Escape</kbd>. Then the arrow keys go from cell to cell |
| Rename a column | Click its name and type |
| Add, move or delete a row or column | Click the number of the row, or the arrow beside the name of the column |
| Make a column wider | Drag its border |
| Undo | <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> |

Folio changes only what you edit. The separator, the quotes and all other rows stay as they are in the file, so other programs can go on using it.

## Text and code

Plain text, JSON, YAML, TOML, XML, CSS, SQL, scripts and the files of most programming languages show with colors. In a note you can read and copy them. To change one, choose **Open original** and type. It is saved by itself.

A note shows the first 1,000 lines of a long file.

To write a few lines of code in the note itself, use a [code block](formatting.md#code) instead.

## On several devices

You can change the same file on two devices, also offline. Folio puts both changes together like in a [note](../devices/offline.md#two-devices-one-note), and the [version history](../organize/version-history.md#pictures-tables-and-other-files) shows the earlier versions.

## Let AI change a file

Ask the [assistant](../ai/chat.md) “Add a column with the walking time to trails.csv”, or “Set the port in config.yaml to 8080”. [Connected agents](../agents/tools.md#change-notes-and-files) can do the same.

## What shows as a link

A file over 4 MiB has no preview. Neither has a file with another kind of text than UTF-8, which some older programs write. You can still download both.
