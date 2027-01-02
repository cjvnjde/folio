---
title: Sheets
description: Spreadsheets in Folio with formulas, formatting, merged cells, filters and tabs, as in Google Sheets, with links to your notes and data from other sheets.
---

A sheet is a spreadsheet of its own, for a budget, a log or a plan that has to calculate. It works as in Google Sheets: free cells in every direction, formulas, formatting and tabs. Type `/sheet` to add one.

For a few rows in the text, a [table](tables.md) is enough.

![A sheet over the full page with the costs of a weekend, and its tools at the top](../images/sheet.webp)

- **Write:** click a cell and type. <kbd>Enter</kbd> goes down, <kbd>Tab</kbd> to the right. On a phone, tap the cell and then the field above the columns.
- **Calculate:** start with `=`, as in `=SUM(B2:B9)`. While you write a formula, click the cells that it needs.
- **Fill:** drag the small square at the corner of a cell. Formulas adjust. Two dates a week apart go on week by week, and “Lesson 1” goes on with “Lesson 2”.
- **Format:** the tools at the top have number formats, fonts, colors, borders, merged cells, alignment, filters and rules for colors that depend on the value.
- **Rows, columns and tabs:** right-click their names to add, hide, freeze or delete them. A double-click on a tab at the bottom renames it.
- **Undo:** <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd>.
- **Close:** choose **Back to the note**, or press <kbd>Escape</kbd>. Changes save by themselves.

Charts inside a sheet, pivot tables and lists to choose from in a cell don't exist. For a chart, [show the cells in the note](#show-it-your-way).

## In the note

The note shows the sheet as it looks, with its tabs below. Click a cell to select and edit it right inside the note, scroll or move past the edge to add more cells, or choose **Expand** to open the sheet at full size.

![A note with a sheet between the text](../images/sheet-in-note.webp)

## Links in cells

Select a cell and choose **Insert link**, or press <kbd>Ctrl/⌘</kbd> <kbd>K</kbd>. Link to a note, a file such as a receipt, a web page, or a place in the sheet such as `#Costs!B2`. You can also type `[[Porto in June]]` into a cell, or drop a file on it.

Links follow a note or file when you move or rename it.

## Use cells of another sheet

`IMPORTRANGE` takes cells from another sheet of your workspace, named like in a link:

```text
=IMPORTRANGE("Budget", "Trip!A3:E9")
=SUM(IMPORTRANGE("Budget", "Trip!E4:E9"))
```

They follow when the other sheet changes. Dates come as numbers, so give these cells a date format.

## Show it your way

[Interactive HTML](interactive-html.md#work-with-a-sheet) in the same note can read a sheet and write into it: a chart, a small dashboard, a slider that changes a value. Ask the [assistant](../ai/chat.md) “Show the totals of this sheet as bars below it”.

## On several devices

You can work on the same sheet on two devices, also offline. Folio combines the cells of both. If both changed the same cell, the later change wins. The same goes for a whole tab when one of them added, moved or deleted rows or columns in it. The [version history](../organize/version-history.md) keeps the other version.

## Let AI fill it

Ask the [assistant](../ai/chat.md) “Make a sheet for the costs of our trip, with a sum for each person”, or “Mark everything over 200 in red”. [With the sheet open](../ai/files.md), select cells, choose **Add to chat** and say “Show these in euros”. [Connected agents](../agents/tools.md#sheets) can do the same.

## The file

A sheet is a text file that ends in `.sheet`, next to your other attachments. It has what you typed and how it looks, and Folio calculates the rest. Other spreadsheet programs can't open it, but you can copy cells there and back. An Excel file [opens to read](../ai/files.md#office-files-and-e-books), and the assistant can make a sheet of it.
