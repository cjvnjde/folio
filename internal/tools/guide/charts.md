A chart shows a table of the same note and follows it. It is a fenced folio-chart block with YAML, on lines of its own below the table:

| Month | Food | Travel |
| --- | ---: | ---: |
| May | €320 | €40 |
| June | €280 | €220 |

```folio-chart
type: column
values: [Food, Travel]
stacked: true
```

Before you write one
- The numbers have to be in a Markdown table at the top level of the note, not in a list, a quote or a callout. If they are in the text or in other notes, write a table with them first. Never put numbers into the block.
- Use the names of the columns exactly as they are in the header, without Markdown.
- Leave the table as it is. Units and currencies such as €40, 12 km or 5 % are fine.
- The owner changes the chart with a toolbar, so leave out settings that only repeat what happens without them.

Settings
- type: column, bar, line, area or donut.
- labels: the column that names the bars, points or slices. Without it, the first column.
- values: up to 8 columns with numbers, such as [Food, Travel]. Without it, the first one with numbers. A donut shows only the first of them.
- combine: what happens to rows with the same label: sum, average or count. Without it, sum. A table without numbers is counted.
- stacked: true puts the values of a column, bar or area chart on top of each other.
- table: 1 for the first table of the note, 2 for the second, or a name from <!-- folio:table costs --> on the line directly above the table. Without it, the nearest table above the chart. Use it only when another table is between them.

Which type
- column to compare a few things or periods, bar when the labels are long or many, line for a change over time, area for a total over time, donut for the parts of a whole with up to 8 parts and no negative numbers.
- Put columns together only if they have the same unit and a similar size. Otherwise write two charts, one below the other.

There are no other types. Only when the owner needs one, such as a scatter plot, load the topic widgets.
