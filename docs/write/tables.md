---
title: Tables
description: Create and edit Markdown tables in Folio by clicking in the cells, change rows and columns, and turn a table into a chart.
---

Type `/table` for a new table. Click a cell and write. Or copy cells from a spreadsheet, or a table from a website, and paste them into the note: the first row becomes the header. Paste them into a cell of a table instead, and they fill it from there. The table grows if it has to.

![A table with one cell open for editing](../images/table.webp)

| Key | Action |
| --- | --- |
| <kbd>Tab</kbd> / <kbd>Shift</kbd> <kbd>Tab</kbd> | Save and go to the next or previous cell. <kbd>Tab</kbd> in the last cell adds a row |
| <kbd>Enter</kbd> | Save and go to the cell below |
| <kbd>Escape</kbd> | Cancel the change of this cell |
| Arrow keys | Go from cell to cell, after <kbd>Enter</kbd> or <kbd>Escape</kbd> |

- **Rows and columns:** open the small menu at the edge of a row or column to add, move or delete it.
- **Width:** drag the border of a column, or choose **Fit column to contents**. Wide tables use the space beside the text.
- **Text in a cell:** write and format it [like the rest of the note](formatting.md). A cell holds one paragraph, without headings or lists. In standard Markdown tables, `\|` produces a literal `|`, so write `\lVert x \rVert` instead of `\|x\|` inside an equation in a cell.
- **Markdown:** the `</>` button shows the table as it is in the file.

For a table in a CSV file, [show the file in the note](text-files.md#tables).

You can drag across several cells to select their text, and then format it, [comment on it](../ai/comments.md) or use it in the chat.

## Make a chart

Hover over a table and choose **Add chart**. It follows the table while you type:

![A table of trails with a chart of their ascent below it, while one number is changed](../images/chart.webp)

Click the chart to choose another type or other columns. [Charts](charts.md) has the details.
