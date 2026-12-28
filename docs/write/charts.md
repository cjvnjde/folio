---
title: Charts
description: Turn a Markdown table in Folio into a chart with columns, bars, lines, areas or a donut that follows the table while you type.
---

Hover over a table and choose **Add chart**. The chart appears below the table, with its toolbar open.

![A table of trails with a chart of their ascent below it, while one number is changed](../images/chart.webp)

Change a number in the table, and the chart follows while you type. The table stays plain Markdown.

**Chart** in the slash menu adds one too. It shows the table above it. In a note without a table, it brings a small one to try.

## Change a chart

Click the chart to open its toolbar. <kbd>Escape</kbd> closes it, and <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> takes a change back.

![A stacked chart of three kinds of costs with its toolbar and the menu for the values](../images/chart-tools.webp)

| Button | What it does |
| --- | --- |
| **Columns**, **Bars**, **Line**, **Area**, **Donut** | The type of the chart |
| **Labels** | The column with the names, such as the months |
| **Values** | The columns with the numbers. A donut shows one |
| **Stacked** | Puts the values on top of each other, to compare the sums. Only for columns, bars and areas with several values |
| **Show source** | Shows the settings as text |

Hover over the chart for the exact numbers. With the keyboard, press <kbd>Escape</kbd> and then <kbd>Tab</kbd> to leave the text, go on to the chart with <kbd>Tab</kbd>, and from one point to the next with the arrow keys.

Drag the mark at the bottom right corner to change the size.

## Rows with the same name

A list of expenses can have many rows for “Food”. The chart adds them up. In **Values** you can choose the **Average** instead, or the **Count** of the rows.

If a table has no numbers at all, the chart counts how often each word is there.

## What counts as a number

A number can have a unit or a currency: `12 km`, `€40`, `5 %` or `1.5M`. Both `1,200.50` and `1.200,50` work, and Folio sees from the whole column which one you use. An empty cell is a gap.

Dates, times and ranges such as `3–5` are not numbers, but good labels.

## Write a chart yourself

A chart is a few lines in the note. One setting is enough, such as `type`:

````markdown
| Month | Food | Travel |
| --- | --- | --- |
| May | €320 | €40 |
| June | €280 | €220 |

```folio-chart
type: column
values: [Food, Travel]
stacked: true
```
````

| Setting | Values |
| --- | --- |
| `type` | `column`, `bar`, `line`, `area` or `donut`. `column` if you leave it out |
| `labels` | A column. The first one if you leave it out |
| `values` | Up to 8 columns. The first one with numbers if you leave it out |
| `combine` | `sum`, `average` or `count` for rows with the same label. `sum` if you leave it out |
| `stacked` | `true` or `false` |
| `table` | `1` for the first table of the note, `2` for the second. The table above if you leave it out |

To keep a chart with its table when you move them, give the table a name: put `<!-- folio:table costs -->` on the line right above it, and write `table: costs`.

A chart shows the first 500 labels, and a donut with more than eight slices puts all but the largest seven into **Other**. For another kind of chart, ask the [assistant](../ai/chat.md) or write [interactive HTML](interactive-html.md).
