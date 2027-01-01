---
title: Interactive HTML
description: Put calculators, sliders and small tools into a Folio note with HTML and JavaScript, and connect them to a table or a sheet.
---

A note can hold small programs: a calculator, a filter, a drawing that moves. They are HTML in the note or in a file beside it. For a chart of a table, [Folio has a block](charts.md).

![A note with an elevation chart and a slider that calculates the walking time](../images/widgets.webp)

You don't have to write them yourself. Ask the [assistant](../ai/chat.md): “Add a slider that calculates my walking time for 6 km.”

## In the note

`/html` adds a small piece to start from. Or copy this into a note, in **Source**, then switch to Live Preview and move the slider.

````markdown
```html-embed
<label for="pace">Minutes per kilometre</label>
<input id="pace" type="range" min="10" max="30" value="16">
<output id="total"></output>
<script>
  const pace = document.querySelector('#pace')
  const total = document.querySelector('#total')
  const update = () => { total.textContent = `${pace.value * 6} minutes for 6 km` }
  pace.oninput = update
  update()
</script>
```
````

An ordinary `html` block shows the code instead of running it.

## In a file

Drop an HTML file into a note, or write `![Ridge loop](assets/elevation.html)`. Everything has to be in that one file. [Here is the chart from the picture](../examples/elevation.html) to download.

## Rules

- Each piece runs on its own and can't read your notes, use the network or change the note. It sees only a table that you share, and the [sheets](#work-with-a-sheet) that the note shows or links to.
- It starts over when you open the note again.
- It also runs where another note embeds this one, with the tables of its own note. In an old version, and in the preview of a template, you see its code.
- It follows your theme if you use `var(--folio-bg)`, `var(--folio-fg)`, `var(--folio-accent)` and `var(--folio-line)`.
- A file can have up to 2 MiB.

> [!CAUTION]
> Code from others can show misleading things. Look at it in **Source** first, and don't type passwords into it.

## Read a table

Write `table=previous` behind `html-embed` to read the table above. The code runs again with each change in the table:

````markdown
| Task | Hours |
| --- | --- |
| Pack | 2 |
| Drive | 5 |

```html-embed table=previous
<p id="sum"></p>
<script>
  folio.watchTable((table) => {
    const hours = (table?.rows ?? []).reduce((sum, row) => sum + Number(row[1]), 0)
    document.querySelector('#sum').textContent = `${hours} hours in total`
  })
</script>
```
````

`table=1` is the first table of the note, `table=2` the second. To keep a table connected when you move it, give it a name: put `<!-- folio:table tasks -->` on the line right above it. Then every piece of HTML in the note can read it with `folio.watchTable('tasks', …)`.

## Work with a sheet

A piece can read the cells of a [sheet](sheets.md) and write into them. The note has to show the sheet or have a link to it:

````markdown
![Budget](assets/Budget.sheet)

```html-embed
<label>People <input id="people" type="range" min="1" max="8" value="2"></label>
<p id="total"></p>
<script>
  folio.watchSheet('Budget', 'Trip!E10', (cells) => {
    document.querySelector('#total').textContent = cells ? `Total: ${cells.texts[0][0]}` : 'No sheet'
  })
  document.querySelector('#people').onchange = (event) =>
    folio.setCells('Budget', { 'Trip!C4': Number(event.target.value) })
</script>
```
````

The sheet calculates, and the page shows the result after each change, also one that you make in the sheet. What a piece writes is saved in the sheet, and the [version history](../organize/version-history.md) keeps what was there before. It can write only after you click or type in it, and a text that starts with `=` stays a text.

## Connect two pieces

Pieces in the same note can send each other values. Here a filter controls a list:

````markdown
```html-embed
<select><option>All</option><option>Open</option></select>
<script>
  const filter = document.querySelector('select')
  const send = () => folio.publish('status', filter.value)
  filter.onchange = send
  send()
</script>
```

```html-embed
<p></p>
<script>
  folio.subscribe('status', (value) => {
    document.querySelector('p').textContent = `Showing: ${value}`
  })
</script>
```
````

## All functions

| Function | What it does |
| --- | --- |
| `folio.watchTable(callback)` | Calls you with the table as `{ headers, rows }`, now and after each change. All cells are text. You get `null` if there is no such table, or if it is too large |
| `folio.watchTable(name, callback)` | The same for a table with a name |
| `folio.watchSheet(sheet, range, callback)` | Calls you with the cells as `{ values, texts }`, now and after each change. Both are lists of rows: `values` has numbers, texts, `true`, `false` and `null`, and `texts` what the cells show. `sheet` is a name as in a link. Without a range, you get all cells of the first tab. You get `null` if there is no such sheet, tab or range |
| `folio.setCells(sheet, cells)` | Writes cells, such as `{ 'Trip!C4': 2, D5: 'Paid', E5: null }`. `null` empties one. Returns a promise, which fails with the reason if it can't |
| `folio.publish(name, value)` | Sends a value to the other pieces of the same note |
| `folio.subscribe(name, callback)` | Calls you with the last value, and with each new one |

`watchTable`, `watchSheet` and `subscribe` return a function that stops them. Names start with a letter and have letters, digits, `-` and `_`, up to 64 characters. Values that you publish are gone when you close the note, and never change the file.

A table can have up to 16,000 cells and 64,000 characters, a range of a sheet 16,000 cells, and a value up to 16,384 characters. `setCells` takes up to 1,000 cells at once. The functions are not there in the chat, or in an HTML file that you open on its own.
