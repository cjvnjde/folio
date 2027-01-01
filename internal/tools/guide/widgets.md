A widget is one self-contained HTML document with inline <style> and <script> in a note. It is in a fenced block that opens with ```html-embed and closes with ``` on lines of their own. An ordinary html fence only shows the code. An HTML file of the vault is shown with ![title](path.html) on its own line.

```html-embed
<style>
  label { display: grid; gap: 8px }
</style>
<label>Minutes per kilometre <input id="pace" type="range" min="10" max="30" value="16"></label>
<p id="total"></p>
<script>
  const pace = document.querySelector('#pace')
  const show = () => { document.querySelector('#total').textContent = `${pace.value * 6} minutes for 6 km` }
  pace.oninput = show
  show()
</script>
```

What a widget can't do
- It runs in a sandbox: no network, no external scripts, fonts or pictures except data: URLs, no access to the note or to files, and no alert, confirm, prompt, localStorage, cookies, downloads or form submission. For a chart of a table, load the topic charts. Draw any other kind by yourself with SVG or canvas.
- It can't edit the note, and starts over whenever the note is opened. Values that have to stay belong in a sheet, which it can also write into, or in a table of the note, which it only reads.
- The functions of folio exist only in a note: not in the chat, and not in an HTML file that is opened on its own.
- In ask_owner's view, folio's only function is folio.setAnswer(text): call it at the start and after each change with all that is set in plain words. Folio shows the text with a submit button, so make none.

Reading a table of the note
- Add table=previous to the opening fence for the nearest table before it, or table=1 for the first top-level table of the note. Leave the table as it is.
- For a name that stays right when tables are reordered, put <!-- folio:table sales --> directly above the table. Then every widget of the note can call folio.watchTable("sales", callback). Prefer the option of the fence, and only name tables that the owner wants to share.
- Call folio.watchTable(table => { ... }) in the block. The callback gets the table now and after each change as {headers: string[], rows: string[][]}, or null when there is none, so handle null and empty rows. A table has at most 16,000 cells.
- All cells are text. Use Number only for numbers, and show labels with textContent. Never copy live data into the code.

Working with a sheet
- The note has to show the sheet or link to it: ![Budget](assets/Budget.sheet). Name it as the link does, such as "Budget".
- folio.watchSheet("Budget", "Trip!A4:E9", range => { ... }) calls back now and after each change with {values, texts}, both lists of rows: values to calculate with (numbers, text, true, false, null) and texts as the cells look. It gets null when there is no such sheet or range. Without a range, it is all of the first tab. Let the formulas of the sheet calculate, and show what they give. Never copy values into the code or a table.
- folio.setCells("Budget", {"Trip!C4": 5, "Trip!A9": null}) writes values into cells, null empties one. Call it from the handler of a click or an input, because it only works after the owner used the widget. It returns a promise: show error.message when it fails. It writes no formulas.

Connecting widgets
- folio.publish("metric", value) sends a small JSON value to the other widgets of the note, and folio.subscribe("metric", value => { ... }) gets the latest one and each new one while the note is open.
- Names of tables and values have up to 64 ASCII letters, digits, _ or - and start with a letter.

Look
- Match Folio in light and dark mode. The sandbox sets color-scheme, the font and the CSS variables --folio-bg, --folio-fg, --folio-accent and --folio-line. Use --folio-fg for text, --folio-bg for surfaces, --folio-line for borders and --folio-accent for highlights, and no fixed colors for these.
- Buttons, fields, sliders and links look like those of Folio by themselves. Don't style them again, and set no background for the page.
- Use responsive widths, so that it also fits a phone.
- The frame follows the natural height of the content. Avoid fixed page heights, heights from the viewport such as 100vh, and empty space.
- Give every control a label, and show a result at once, before the first input.

Changing a widget: read its whole block first, and patch only the lines that change.
