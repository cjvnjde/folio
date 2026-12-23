# Writing in Folio

Folio is a single-owner workspace. A **vault** is a directory of Markdown notes, folders and attachments. Sign in with the owner password. You don't need an AI provider, Git remote or offline cache to start writing.

## Start with a note or bring your own

1. Choose **New note** for a blank page at the root. To organize it first, choose **New folder**, type `Projects` in the tree, press Enter and use the **+** beside `Projects`. Right-click a folder to create another folder inside it.
2. Type `Launch` in the focused title and press Enter. Folio names the file `Launch.md`. **Add icon** lets you search emoji or upload an image. Search tolerates typos and finds related ideas: *budget* finds money and *deadline* finds clocks. With AI enabled, **Suggest emoji** (Ctrl+Enter in the search) asks the chat model for emoji that fit your words and shows them first. **Generate icon** has the image model paint a custom icon from a description, the page title by default. Its plain background becomes transparent, and nothing changes until you choose **Use icon**. Emoji appear in the filename. Custom icons are static PNGs in `assets/page-icons/`, linked to the page even after a rename. The title is independent of Markdown headings.
3. Type `/h1`, press Enter and type `Release checklist`. On the next line type `/todo`, press Enter and type `Test the installer`. Click the checkbox to change the Markdown. Select text for formatting or a comment.
4. Edits save automatically. Click the sidebar cloud to sync immediately or hover to check for **Synced**. **Saved on device** is not a server acknowledgement.

Use the header controls for text style. Choose **Insert block** for an image or table, or use their shortcuts on wider screens. The menu also offers a divider, a [callout](#callouts), a [collapsible block](#collapse-headings-and-long-text), [flowchart](#flowcharts), [sequence diagram](#sequence-diagrams), code block, interactive HTML, [live chart](#live-tables-and-linked-widgets), equation block or file, and three things that stay inside a line: **Footnote** (see [Footnotes](#footnotes)), **Inline code** and **Equation**. In Live Preview you can also type `/` at the start of a line or after a space: type a few letters of a text type, block or [template](#templates), such as `h2`, `todo` or `table`, and press Enter. An empty line under the caret shows this hint. Type `/image` or `/video` to pick one or more pictures or videos from your device, or to [add one from a link](#images-and-videos-from-the-web). **Insert block → Image or video** opens an empty frame that accepts dropped files, **Attach** or **Link**. With image generation enabled, choose **Generate** there, or type `/generate` to start with the description. Write what you want to see, pick landscape, square or portrait and press Enter. Escape stops a picture that is being made and keeps your words; without one it goes back. Only the prompt, with the chosen shape, and the model go to the provider. The resulting image is saved as an ordinary attachment named after the first words of the prompt.

On a phone or tablet, a row of the same text types and blocks replaces the chat bar while the on-screen keyboard is open. Swipe it sideways for the rest. Its first button opens the page chat over the note. Tap the note to bring the row back, or close the keyboard to return to the chat bar.

On a phone, swipe right anywhere on the note to bring in the file tree, and left to put it away. Start a little inside the screen: Android uses the very edge to go back. A table that is scrolled sideways scrolls back first.

Comments, the page chat, **Contents**, **Backlinks** and **Version history** come up from the bottom of a phone. Swipe one up to fill the screen, down to make it smaller again, and down once more to close it. While it fills the screen, what is in it scrolls first. On Android, the back button closes an open menu, panel or dialog before it leaves the note.

Press and hold a word to select it, then drag the handles. The phone's own menu cuts, copies and pastes. While text is selected, the row at the bottom has **Chat**, **Comment**, the text styles and the text types, so nothing covers the handles. Press and hold a picture, diagram or equation for its menu.

An **Equation** is written as a formula, in its place in the text. An **Equation block** is larger and has a line of its own. The toolbar has the most common parts: fraction, power, index, root, sum and integral. Its three menus hold the others: structures such as brackets, limits and matrices, then symbols, then Greek letters. Many of them can also be typed: `/` makes a fraction, `^` a power and `_` an index, and `sqrt`, `alpha` or `<=` turn into what they stand for. Tab and the arrow keys go from one part to the next. In a matrix, the toolbar also adds and removes rows and columns. Select existing LaTeX in the note first to turn it into an equation.

A part that is still missing shows as a faint box, also after the equation is closed, and clicking the equation takes you back to it. Press Enter or Escape, or click elsewhere, to close an equation and keep writing after it. One that is left empty goes away. To edit it again, click it or press Mod+Enter with the caret beside it. The `</>` button shows its LaTeX. An equation that the formula editor can't show, or one with a mistake in it, opens as LaTeX.

Right-click in the editor and choose **Attach files**, drop files into a note or paste an image. A `.md` file becomes a note; other files become attachments. In Live Preview an image or video gets a line of its own: text typed, pasted or dropped right beside it goes on the line above or below. Several pictures and videos attached at once share one line, which shows as a [gallery](#picture-galleries). If a file can't be attached, Folio names it and attaches the others. **Source** leaves text exactly where you put it. Notes must be valid UTF-8 and at most **4 MiB**. The upload limit defaults to **64 MiB** per file. Uploads use available names instead of overwriting files; identical attachments at the same path can be reused. To bring an entire folder tree, [import a vault](operations.md#import-an-existing-vault).

### Install it as an app

Folio can open from an icon in its own window, without the browser's bars. The server must use HTTPS.

- **iPhone and iPad:** open Folio in Safari and choose **Share → Add to Home Screen**.
- **Android:** open Folio in Chrome and choose **Install app** or **Add to Home screen** in its menu.
- **Computer:** use the install icon in the address bar of Chrome or Edge, or **File → Add to Dock** in Safari.

On Android, the bar below the app and its opening screen use the background color of the theme you last had open. Chrome applies a change of theme there later: it checks about once a day and updates the app while it is closed. To see it at once, wait for **Synced**, then remove the app and install it again.

On an iPhone or iPad the app keeps its own data, separate from Safari's. Sign in there once and wait for **Synced** before [working offline](sync.md#before-going-offline).

## Organize and navigate

**Toggle sidebar** opens the tree. Click a folder to expand or collapse it. Click the arrow next to the current filename for **Page actions**: show the contents, chat about the page, **Copy as Markdown**, **Download Markdown**, **Download ZIP** and **Save as [template](#templates)**. **Reveal active file** at the top of the tree shows the open note there. Back and Forward navigate opened notes and heading links.

Folio keeps the editor state for up to six recent notes in this tab. Reopening an unchanged note restores the caret, scroll position and undo history. Very large notes and notes that changed on another device open with fresh editor state.

Right-click a row, long-press it or press Shift+F10:

- **Rename** (F2) edits a name in place. Press Enter to accept or Escape to cancel. A note can also be renamed through its page title; click the current filename in the header to focus it. Use a unique, visible name without a leading dot, slashes, colon or control characters.
- To move an item, drag it within the tree. Hover to expand a folder; drop on a file to use its parent, or on empty tree space for the root. A folder cannot move into itself or its descendants. From the keyboard, press Alt+M on a focused row to choose a folder or **Vault root**.
- **Duplicate** makes a sibling such as `Launch copy.md`. Folder copies include children and can be partial if interrupted. Copying a note creates a new note from its text, not a second copy of its history or discussions.
- **Copy path** copies the item's path in the vault, such as `Projects/Launch.md`.
- **Copy link** copies a signed-in browser URL of the form `/n/launch-plan-k3f9x2`: the note's name and a short code. Only the code finds the note, so the link survives a rename, and opening it shows the current name in the address bar. Links of the older form `/n/{id}` keep working. A link doesn't grant access. For a particular heading, jump there from **Outline** and copy the resulting URL from the address bar.
- **Download original** saves a file. **Page actions → Download Markdown** saves the editor text without attachments or comments.
- **Page actions → Download ZIP** saves the note with the images, videos and other files in it, the notes it links to or embeds, and the files of those notes. Notes that only a linked note links to stay out. Everything keeps its folder, so the links still work after unpacking. Comments, history and generated page icons are not included. This needs a connection.
- **Move to trash** immediately moves the item and folder contents. Open **Trash** at the foot of the sidebar to restore it within 30 days. **Clear trash** permanently deletes all trashed items after confirmation and requires a connection.

Select several items as in a file manager: Cmd-click (Ctrl-click elsewhere) adds or removes one, Shift-click or Shift+Up/Down selects a range, Mod+A in the tree selects every visible row and Escape clears the selection. Right-click the selection to **Copy paths** or move every item to trash, press Delete to trash them, or drag one of them to move them all. A plain click opens an item and clears the selection.

Daily cleanup removes unreferenced attachments, including images. Keep a link in a note for files you want to keep. Links in trashed notes still count until the notes expire or you clear Trash. After the last reference is gone, the next daily cleanup can remove the file. A backup or earlier Git checkpoint may still contain it.

### Find a file, a phrase or a reference

**Search** covers the whole vault. Note and folder names rank before matches in Markdown. A few typing mistakes are fine. Enter opens the first result; use Up/Down to change the selection. Choosing a folder reveals it in the tree. Type `#` to list your [tags](#tags), then choose one to search only the notes that have it. Offline, results depend on cached documents.

Press Mod+F to **Find in note**, or choose it in the menu next to the page name on a phone or tablet. It searches the full Markdown source for exactly what you type. Enter steps through matches, Shift+Enter goes back. Expand the arrow to reveal **Replace with**, **Replace** and **Replace all**.

Open the menu next to the page name in the breadcrumbs and choose **Show contents** to list the note's headings left of the text. Click a heading to jump to it. The outline marks the section you are in: the caret's section while the caret is on screen, otherwise the section in the middle of the page. In the top-right toolbar, choose **Backlinks** to open a note that links here. On a phone, **Backlinks** and **Version history** are in the menu next to the page name. Choose another panel to switch to it, or click the active button again to close it.

### Keyboard map

**Mod** means ⌘ on macOS and Ctrl elsewhere. Use workspace shortcuts outside dialogs and form fields; editor shortcuts need focus in the note. If the browser or OS takes a shortcut, use the corresponding control.

| Keys | Action |
| --- | --- |
| Mod+O or Mod+Shift+F; Mod+K without a selection | Search the vault |
| Mod+B / Mod+I / Mod+U / Mod+Shift+X | Bold / italic / underline / strikethrough |
| Mod+` or Mod+K with selected text | Inline code or link |
| Mod+Alt+0 through 3 | Paragraph or heading level 1–3 |
| Mod+Shift+7 / 8 / 9 | Numbered list / bulleted list / checklist |
| Mod+F | **Find in note** |
| F3 or Mod+G; add Shift for previous | Next or previous match in the note |
| Mod+Alt+G | Go to a line in the editor |
| ⌘⌥[ / ⌘⌥] on macOS, Ctrl+Shift+[ / Ctrl+Shift+] elsewhere | Collapse / expand the heading or block around the caret |
| Mod+E | Switch **Live Preview** / **Source** in the header |
| Mod+click or Mod+Enter with the caret on a link | Follow the link; in Live Preview you can also place the caret in it and choose **Open** |
| Mod+Enter with the caret beside an equation | Edit the equation; Enter or Escape closes it |
| Mod+Enter with the caret beside the number of a footnote | Open its text; Enter saves it and Escape cancels |
| Mod+Enter with the caret beside a dynamic view | Open its toolbar; Escape closes it |
| Mod+Enter with the caret beside a flowchart or a sequence diagram | Edit the [flowchart](#flowcharts) or the [sequence diagram](#sequence-diagrams); Escape closes it |
| In an open flowchart: Tab / arrow keys; add Shift for larger steps | Go to the next box or arrow / move the picked box |
| Enter or F2 / Mod+Enter / Delete on a picked box, arrow or group | Edit its text / add the next box / delete it, or ungroup |
| In an open sequence diagram: Tab / arrow keys | Go to the next part / move the picked part by one place |
| Enter or F2 / Mod+Enter / Delete on a picked part | Edit its text / add a message, or the reply to the picked one / delete it, or ungroup a frame |
| Click a tag in Live Preview, Mod+click it in Source, or Mod+Enter with the caret in it | Show the notes with this tag |
| Mod+Shift+V | Paste text without the rich-text conversion |
| Tab / Shift+Tab | Indent / outdent lines; in a list, move the item under the one above or back out, and renumber; while filling in a template, go to the next or previous blank; Tab or Enter accepts an active completion |
| Mod+Z / Mod+Shift+Z | Undo / redo in the current editor |
| Mod+Alt+M | **Comment** on selected text |
| Mod+J | Focus the page composer with the current selection, if any |
| Mod+S | Attempt to save and sync, not a Git checkpoint |
| Escape | Dismiss the current menu, drawer or panel, or collapse the composer and return to the editor |

With a **tree row focused**, Up/Down move between visible rows, Home/End go to the ends, and typing a name prefix jumps to a matching row. Right expands or moves to the first child; Left collapses or moves to the parent. Enter or Space opens a file or toggles a folder. Use Shift+F10 or the context-menu key for **Actions**, F2 for **Rename**, Alt+M to move, and Delete to move an item to Trash.

With `VIM_MODE=true` in the server settings, the note body starts in Normal mode. Use `i` to insert, Escape to return to Normal, `v` for Visual mode and `:w` to request a sync. The mode appears below the editor. Vim bindings take precedence inside the note; titles and chat use normal text input.

## Write and preview Markdown

**Live Preview** and **Source** edit the same text. By default Live Preview keeps Markdown markers hidden, even while you edit. Select text to format it, use shortcuts or type `/` for a command. A `# `, `- ` or `**` typed there stays a visible character; write Markdown as text in **Source**. A `#` right before a word starts a [tag](#tags). Turn on **Settings → Appearance → Reveal Markdown on focus** to see the syntax around your caret. **Source** shows the Markdown and line numbers throughout. In Source, rest the mouse on a picture, a Mermaid diagram, an HTML chart, a dynamic view or a formula to see it rendered. The preview appears above or below the mouse, and goes away when you move the mouse, type or scroll. Links to notes show what is in the note in the same way. Switching modes doesn't convert the note. Turn on **Settings → Appearance → Show invisible characters** to mark spaces with dots, tabs with arrows and line breaks with ¬ in either mode. Non-breaking and zero-width spaces are highlighted too.

Drag across text in one or more cells to select it. Right-click the selection or use the table’s comment icon to discuss the selected passage. With no text selected, right-click and choose **Comment** or use the icon to discuss the entire table. For a selection within one cell, the toolbar also offers inline formatting. A selection spanning multiple cells includes the intervening Markdown separators.

Wide tables can use the space on either side of the text column. Column widths are saved in this browser. Click once in a table cell to place the caret and edit. The blue outline marks the active cell. A new table starts in its first cell. Tab saves and moves to the next cell, Shift+Tab moves back and Escape cancels the current edit. Leaving the cell any other way saves it too, including opening another page or closing the tab. If the note changes on another device while you type, the cell stays open with your text. With a cell selected, the arrow keys move between cells; Up from the first row, Down from the last row or Escape returns to the text. Open the row or column menu to insert, move or delete. Drag a column boundary to resize it or choose **Fit column to contents**. **Show source** opens the Markdown table.

Click or select code directly inside a code block. Use its language dropdown to pick a common language or search all of them, and its copy button to copy just the code.

Try this in `Projects/Launch.md`:

````markdown
---
status: draft
---
# Release checklist

**Build** the *package*, ~~skip~~ ==run== the tests and check `version`.[^1]

- [x] Build locally
- [ ] Test the installer
  - Check the signature

> [!NOTE] Packaging
> Keep the previous build. ^rollback

| Platform | Result |
| --- | --- |
| Linux | Pending |

The estimate is $n^2$.

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

```mermaid
flowchart LR
  Build --> Test --> Publish
```

[^1]: Compare with the previous release.

%%This annotation is part of the file.%%
````

- Use `#` through `######` for headings, `---` between paragraphs for a rule, `>` for a quote, and `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]` or `[!ERROR]` for a [callout](#callouts). At the very start of a file, `---` followed by a YAML key or comment opens frontmatter; close it with `---` or `...`.
- Use numbered or bulleted lists. Enter continues a list or a quote, and Enter on an empty item or empty quoted line ends it. Tab moves an item under the one above and Shift+Tab moves it back out; numbered items renumber. Task boxes toggle `[ ]` and `[x]`. `[^1]` is the marker of a [footnote](#footnotes), and a line that starts with `[^1]:` has its text.
- Backslash-escape punctuation to keep it literal. Use backticks for inline code and a fenced block with a language name for highlighted code. `%%…%%` and HTML comments collapse to dots in preview. **They are still in the note**, unlike passage discussions.
- Pasting prefers Markdown clipboard content, then converts cleaned rich HTML to Markdown. HTML over 500,000 UTF-16 units skips conversion. For literal text use Mod+Shift+V. Clipboard files are handled as uploads.

### Collapse headings and long text

In Live Preview, hover over a heading and click the arrow beside it to hide everything up to the next heading of the same or a higher level. On a touch screen the arrow is always visible.

For long text that should stay out of the way, choose **Insert block → Collapsible** or type `/collapsible`. Type a title, press Enter and write the text. It can hold any Markdown, including lists, tables, images, code and other collapsible blocks. Press ↓ on its last line or click below it to continue after the block. Backspace at the start of the title turns the block back into ordinary text.

A block is standard HTML around Markdown, so GitHub and many other apps fold it too. Keep the blank lines next to the tags:

```html
<details><summary>Full log</summary>

Any **Markdown** here.

</details>
```

Blocks start collapsed, or open with `<details open>`; headings start open. What you open or collapse is remembered per note in this browser. It isn't written to the note or synced. Find in note, links to a heading and comments open the section they lead to. Source always shows the full text.

### Callouts

A callout puts a few lines in a coloured frame. Type `/note`, `/tip`, `/important`, `/warning` or `/error` in Live Preview, or choose **Insert block → Callout** for a note. The caret starts in the title, where the name of the type shows faintly. Type a title of your own or leave it, and press Enter to write the text. Enter on an empty line ends the callout.

To change the type, click the icon or type `/` and another type in the title. Your title and text stay as they are. Backspace at the start of the title takes the frame away and keeps the text.

In the file a callout is a quote:

```markdown
> [!WARNING] Hot pan
> Use a cloth.
```

GitHub shows a callout only for `NOTE`, `TIP`, `IMPORTANT`, `WARNING` and `CAUTION` without a title of their own, and an ordinary quote for the rest. Obsidian shows all of them. Names that other apps use, such as `[!question]`, keep their name in the file and get the closest look.

### Footnotes

Type `/footnote` after a word in Live Preview, or choose **Insert block → Footnote**. The number goes right behind the word, and a small box opens for the text. Enter saves it, Shift+Enter starts a new line and Escape cancels. A click elsewhere saves too.

Rest the mouse on a number to read the footnote, and click the number to change it. With the caret beside a number, Mod+Enter opens it. An empty box removes the footnote, and so does Backspace behind the number. The text stays if another number leads to it.

The texts are at the end of the note, or below the last footnote text that is there:

```markdown
Water boils at 100 °C.[^1]

[^1]: At sea level.
```

A new footnote gets the next free number, so the numbers in the note never change. In Source, click a marker to jump to its text.

### Properties and dynamic views

Live Preview shows a note's properties as a table above the text. Click **Properties** to open or close it; Folio remembers that choice for all notes, and a closed table lists the property names. Change a name, type or value right in the table. A type or checkbox change saves at once, and other changes save when you press Enter or leave the table. Enter list items separated by commas. On a note without properties, hover over the title and choose **Add properties**. Removing the last property removes the header. Headers up to 64 KiB with simple fields support this editor. The values are ordinary YAML front matter. Source mode lets you edit nested values and other YAML directly. Each properties save is one editor Undo step.

```markdown
---
status: active
tags: [launch, work]
due: 2027-01-12
related: "[[Release checklist]]"
---

- [ ] Confirm the release date
```

A dynamic view lists other notes, or the tasks in them. Choose **Insert block → Dynamic view**, or type `/view`. The rows come from the notes in the vault, including available offline copies. Click a title to open its note.

Click anywhere else in a view, or press Mod+Enter with the caret beside it, to open its toolbar:

- **Table** or **List** is how the rows look.
- **Notes** or **Tasks** is what the view lists, from all folders or one of them.
- **Columns** adds and removes columns. Drag one by its handle to move it, or use the up and down arrow keys there.
- **Filter** takes a property and then a value. Pick one that your notes have or type another. A note has to match all filters.
- **Sort** has the column to sort by, the direction and the most rows to show.

The view changes at once, and each change is one Undo step. Press Escape or click elsewhere to close the toolbar.

Only the settings are stored in the note, as YAML in a code block. The `</>` button shows it, and you can change it there as well. The toolbar changes nothing else in it, so your comments and the order of the settings stay. A view with a mistake opens with its YAML and says what is wrong.

```folio-view
source: notes
layout: table
folder: Projects
columns: [note, due, status]
filters: {tags: work, status: active}
sort: due
```

For an open-task list, use the following block.

```folio-view
source: tasks
layout: list
columns: [task, note]
filters: {done: false}
sort: note
```

Omit `folder` to include all folders. Filters must all match a property value or a list item. A view has up to 20 columns. They accept property names, `note`, `path`, `folder`, and for task rows `task` and `done`. Prefix the sort name with a minus sign for descending order. Views show 100 results by default. Set `limit` from 1 to 500. A count identifies notes unavailable on the device.

### Flowcharts

Click a flowchart to edit it in its place, without writing Mermaid code. Choose **Insert block → Flowchart**, or type `/flowchart`, for a new one.

- **Move** a box by dragging it. It snaps into line with other boxes. Shift-click picks several boxes to move them together.
- **Connect** boxes by dragging one of the four circles around a box to another box. Drop it on an empty place to add a box there. A click on a circle adds the next box on that side.
- **Add** a box, a decision or another shape with the toolbar. With a box picked, the new one is connected to it. A double click on an empty place adds a box there.
- **Write** in a box or on an arrow with a double click, or pick it and type.
- **Pick** a box to change its shape, or an arrow to change its line and its ends. Drag an end of a picked arrow to another box or another side. Delete removes what is picked, and a box takes its arrows with it.
- **Group** the picked boxes with the group button. Without a picked box, it adds a group with a new box in it. Click a group beside its boxes to pick it: then drag it to move everything in it, press F2 to change its title, or choose **Ungroup** to keep only the boxes. Drag a box into a group or out of it to change where it belongs. A group goes away with its last box.
- **Arrange** puts everything in order again. Its menu has the direction, such as **Left to right**. Until you move a box, that happens by itself with every change.

Right-click a box, an arrow, a group or an empty place for a menu with the same actions. The menu of a box can also put it into another group. The expand button gives the diagram the whole page, where you can zoom and move around. Press Escape or click elsewhere to close the diagram. On a touchscreen, tap a box before you drag it.

A diagram has the same size while you edit it and after that. It shrinks only when it is wider than the page. One that you [resized](#what-previews-can-display) keeps its scale.

The note keeps ordinary Mermaid code, and Folio changes only the part that you changed. The places of boxes that you moved are saved as lines such as `A@{ x: 40, y: 80 }`. The side of a box where an arrow starts or ends is not saved: Mermaid chooses it again when the diagram closes. The `</>` button shows the code above the diagram, and you can edit both. A flowchart with a mistake opens as code. So do kinds of diagrams that have no editor, with **Show source**.

### Sequence diagrams

A sequence diagram shows who says what to whom, from top to bottom. Click one to edit it in its place. Choose **Insert block → Sequence diagram**, or type `/sequence`, for a new one with two boxes. Type their names one after the other.

- **Add a message** by dragging from the line below someone to the line of someone else, at the height where it belongs. Then type its text. Drop it on an empty place to add someone there. A message that goes straight back becomes a dotted reply. Mod+Enter writes a text and adds the reply at once.
- **Move** a message, a note or a frame by dragging it up or down. The others make room, so you see the result before you let go. Drag a name to the left or right to change the order.
- **Change who** sends or gets a message by dragging one of the two circles at the ends of the picked message.
- **Write** any text with a double click, or pick the part and type.
- **Add** a box, a person, a note or a loop with the toolbar, or with a double click on an empty place for a box. A note can go over one or more people: drag its circles to make it wider, or drag it beside someone.
- **Frame** messages: Shift-click several and choose the loop button. The list beside it has the other kinds, such as **Either or** and **Optional**. Drag the top or bottom border to take in more or less, and the line between two parts to move it. **Ungroup** takes only the frame away.
- **Pick** a message to change its line and its ends, add the reply, or show that the other side is busy until it answers. Pick someone to change their shape.

Right-click a part or an empty place for a menu with the same actions. The toolbar also turns on numbers for the messages. The full page view, `</>`, Escape and touchscreens work as for flowcharts.

The note keeps ordinary Mermaid code, with your comments and names. Folio changes only the lines that you changed. A diagram with a mistake, or with something that only code can say, opens as code.

### Templates

A template is an ordinary note in a folder named `Templates` at the root of the vault. Write one there, or open a note you like and choose **Page actions → Save as template**. Then use it in one of these ways:

- **On an empty page**, choose it under **Or start from a template**. Hover over a name to see the page it makes. The row is gone as soon as you write something.
- **Anywhere in a note**, type `/` and a part of its name, or `/template` for all of them. The text goes where the caret is.
- **For every new note in a folder**, add the property `folder: Trips` to the template. Subfolders are included, and the template of the closest folder wins. Use a list for several folders, or `/` for the whole vault.

```markdown
---
folder: Trips
tags: [trip]
---

**Where:** {{Where to?}}
**Planned on:** {{date}}

- [ ] Book transport
- {{First idea}}
```

Words in double braces are a **blank** to fill in. The first one is selected: type over it, then press Tab for the next. A blank you skip stays in the note as `{{…}}`. Click it to fill it in later, or select it and press Backspace to remove it.

`{{date}}`, `{{time}}` and `{{title}}` fill themselves in, as `2026-12-22`, `09:05` and the title of the page. For another form, add a [format](https://day.js.org/docs/en/display/format), such as `{{date:D MMMM YYYY}}` or `{{date:[Week] W}}`. On a page without a title yet, the title is filled in once you type one.

A template's properties go to the note, except for `folder`. A note that has properties keeps its own values, and lists such as `tags` get the new items. A blank in a property becomes an empty value. Relative links still lead to the same files. One Undo removes everything a template added.

[The assistant](ai.md#using-the-assistant) and [connected agents](mcp.md#templates) can make templates and start notes from them too.

### Tags

Type `#` and a word, such as `#trip`, anywhere in the text. Folio suggests the tags you already use; choose **New tag** or just keep typing for another one. A tag can hold letters of any language, numbers, emoji, `_` and `-`, but needs more than digits, so `#12` stays text. Write `#trip/hiking` for a tag inside another: `#trip` finds it too. Upper and lower case are the same.

The `tags` property works as well, for tags that don't belong in the text: `tags: [trip, family]`.

**Click a tag** to search the notes that have it. Type to narrow them down. Press Backspace in the empty field, or the × on the tag, to search everything again. Type `#` there to see all tags and how many notes have each.

A `#` in code, in a web address or in the middle of a word is not a tag. Neither is `# ` with a space, which is a heading in Source. To write a visible `#word` that isn't a tag, use `\#word` in Source.

### Links, headings and blocks

Type `@` in prose to search other notes by name or folder. Click a result or press Enter or Tab to insert a relative Markdown link such as `[Trip plan](Travel/Trip%20plan.md)`. Escape closes the picker. This works offline with the local catalog. In chat, `@` still attaches context to a prompt.

Type `[[` to look up a note or attachment by name, or by path after a `/`. Folio inserts just the name, such as `[[Launch]]`, or the path when another file has the same name. Type `#` **inside the brackets** after a unique note target, or immediately after `[[` for this note, to suggest headings and block IDs. Accept with Enter or Tab. Add `|label` before `]]` to change the display text, not the target. A link whose note or file does not exist is gray with a dashed underline.

From `Projects/Review.md`, with the example note above:

| Write | Destination |
| --- | --- |
| `[[Projects/Launch\|checklist]]` | `Projects/Launch.md`, displayed as “checklist” |
| `[[./Launch#release-checklist]]` | The sibling note's heading |
| `[[#Next steps]]` | A heading in the current note |
| `[[Projects/Launch#^rollback]]` | The line ending in ` ^rollback` |
| `[Checklist](Launch.md#release-checklist)` | Relative Markdown link to the same section |
| `[Index](/Index.md)` or `[Index](../Index.md)` | `Index.md` at the vault root |

Reference-style links such as `[Checklist][release]` with a separate `[release]: Launch.md` definition also work. HTTP(S) and `mailto:` links open outside the vault. Use forward slashes, exact filename case and `%20` for spaces in Markdown paths. Don't encode path separators. A heading can be addressed by title or a lowercase slug with punctuation removed and whitespace replaced by hyphens. Repeated slugs get `-1`, `-2`, and so on. Give blocks distinct IDs using letters, digits, `_` or `-` after `^` at the end of a line.

**Which `Launch` opens?** Markdown paths start beside the source file unless prefixed with `/`. Wiki paths start at the vault root unless prefixed with `./` or `../`. Folio tries the exact path, then adds `.md`. For a short `[[Launch]]`, a root match wins **even over a sibling**. Next comes a sibling, then a vault-wide filename match. Multiple remaining matches open **Choose a destination**. Use the full path to make the choice permanent.

Hover over a Markdown link or wiki link to preview a uniquely resolved note. Moving or renaming a file updates recognized links, embeds and quoted property links, and the paths in HTML such as `<img src="assets/logo.png">`. Attachments stay where they are when only the note moves. Folio expands short links when a new filename would redirect them.

A missing file can offer **Create linked note?** Check the proposed path before accepting. A bare missing name creates beside the source. Wiki paths beginning with `./` or `../` are relative to the source folder. Other wiki paths with a slash start at the vault root. A missing heading or block in an existing note doesn't create one. On server-accepted moves and renames, Folio adjusts recognized links that previously resolved, including relative paths inside moved notes and in the `<img>` and `<a>` tags of HTML. Don't rely on rewriting ambiguous names, code samples or plain text.

## Attachments and embeds

- **Attach, paste or drop a file** to insert a relative Markdown path. Images, audio, video and HTML files get `!` embeds; other files get ordinary links. By default `Projects/Launch.md` uses `Projects/assets/`. The server can override this with `ATTACHMENT_FOLDER` for new files.
- In Live Preview, double-click an image to zoom in, or use the zoom icon in its top-right corner. To edit its Markdown link, right-click it and choose **Show source**. The preview stays visible while you edit the link. Source mode shows just the Markdown.
- **Videos look like pictures**: Live Preview shows the first frame with a play button. Press it, or double-click the frame, to watch the video over the page; Space pauses it. Everything else works as for an image, from resizing and dragging to [galleries](#picture-galleries). MP4, M4V, MOV, WebM and OGV files work if your browser supports their codec. H.264 in an MP4 file plays everywhere.
- **Drag a note from the tree into the editor** to insert a wiki link. Add `!` to embed instead. Removing a link doesn't trash its target.
- **Embed a note** with `![[Projects/Launch]]`, a section with `![[Projects/Launch#release-checklist]]`, or a block with `![[Projects/Launch#^rollback]]`. A section includes subheadings up to the next heading of equal or higher rank. The preview is read-only and leaves out the note's properties. Use **Open original** to edit the target, **Show source** to edit the embed, or **Choose** / **Resolve** for ambiguous or missing targets.
- **Embed media** with `![Build output](assets/build.png)`, `![[Projects/assets/build.png|480]]` for a width in pixels, or `![[Projects/assets/manual.pdf]]`. Use **Previous page** and **Next page** for PDFs. Audio uses browser controls and depends on codec support. Open attachments from the note rather than the tree.

### Canvases

A canvas is a drawing without edges: boxes, arrows, text, pen strokes and pictures, wherever you put them. Type `/canvas` or choose **Canvas** in the insert menu. This adds an empty one below the line you are on and opens it.

The note shows a canvas as a window. Drag to move around in it. Pinch, or turn the wheel with Ctrl/⌘ held, to zoom. **Fit canvas** shows all of it. Drag a corner to resize the window. The size is saved in this browser, not written to Markdown.

Double-click the canvas, or choose **Expand canvas**, to draw over the full page. The toolbar has a pen, an eraser, shapes, arrows, lines and text, with their shortcuts in the tooltips. Hold Space or use the hand to move around, and Ctrl/⌘ with the wheel to zoom. Escape closes the canvas.

Changes are saved to the file by themselves, also offline. Two devices can work on the same canvas: Folio [combines their shapes](sync.md#how-the-server-combines-canvases). All notes that show the file show the change. The file has its own [version history](#compare-and-recover-versions).

The assistant can [draw on a canvas](ai.md#canvases) too. Ask for one in chat, or comment on one in the note.

A canvas is an `.excalidraw` file, the format of [Excalidraw](https://excalidraw.com), among the attachments of the note. Drop such a file into a note, or write `![](assets/Plan.excalidraw)` yourself, to show one that you already have.

### Images and videos from the web

Type `/link` or `/youtube` and choose **Image or video from link**, paste the address and press Enter. Folio checks that it loads and inserts it with a name: the title of a YouTube or Vimeo video, or the file name. You can also write it yourself:

```markdown
![Big Buck Bunny](https://www.youtube.com/watch?v=aqz-KE-bpKQ)
![Flower](https://example.com/clips/flower.mp4)
![Lake](https://example.com/photos/lake.jpg)
```

- **YouTube and Vimeo** videos show their picture with a play button, like [your own videos](#attachments-and-embeds). The site's player opens over the page and loads only when you press play. A time in the link, such as `?t=90`, sets where it starts. Some owners don't allow playing on other sites, and YouTube refuses many music videos when Folio is opened at an IP address such as `127.0.0.1`. The player then links to the video.
- **Video files** need an address that ends in the file name, such as `.mp4`.
- Other pages that contain a video or an image don't work. Use the address of the file itself.

These stay links: they need a connection, and they stop working when the other site removes them. Attach a file to keep it in the vault. See [what other sites can see](security.md#untrusted-documents-and-integrations).

### Picture galleries

Two or more pictures on one line, with nothing else beside them, show as a gallery. Images and videos can share one. It starts at the text and scrolls sideways to the edges of the page:

```markdown
![Lake](assets/lake.jpg) ![Boat trip](assets/boat.mp4) ![Camp](assets/camp.jpg)
```

Scroll with a trackpad or a finger, or use the arrows at the sides. Double-click a picture to zoom in, then swipe through the gallery or use ← and →, the arrows or the thumbnails. A video you reach that way waits for you to play it. A magnified picture moves around under your finger; at its edge, the next swipe goes on to the next picture.

Pictures on lines of their own stay below each other. A gallery works in lists, embedded notes and earlier versions too, but not in table cells. Inside a collapsible block or an embedded note, it stays within the frame. Its pictures share one height, so they have no resize handles.

Attach several pictures at once to start a gallery, or drag a picture to the side of another one. Drag within the gallery to change the order, or between two lines of text to take a picture out. Click a picture or step through them with ← and → to select one. Backspace removes one picture at a time, and so does right-clicking a picture and choosing **Delete image**.

### Interactive HTML

Drop a self-contained HTML file into a note, reference an existing one with `![[assets/chart.html]]`, or use an `html-embed` fence in a note or AI reply:

````markdown
```html-embed
<style>button { color: royalblue }</style>
<button id="count">0</button>
<script>
  const counter = document.getElementById('count')
  counter.onclick = () => counter.textContent = Number(counter.textContent) + 1
</script>
```
````

Standalone `<iframe srcdoc="…"></iframe>` blocks also work. Folio displays the `srcdoc` contents and ignores external frame URLs. Each preview runs in an isolated frame. Keep scripts and styles inside the document. A widget can receive [table data and messages](#live-tables-and-linked-widgets). It cannot browse the workspace, fetch dependencies or save changes back to the note. Reopening can reset the widget. HTML files are limited to 2 MiB, inline widgets to 2,097,152 UTF-16 units. Use a regular `html` fence to show code without running it.

Interactive previews follow the app theme and fit their contents unless you specify dimensions or resize them. Use `var(--folio-bg)`, `var(--folio-fg)`, `var(--folio-accent)` and `var(--folio-line)` in custom styles to follow theme changes. Avoid fixed canvas heights or viewport-sized wrappers when you want an automatic fit.

### Live tables and linked widgets

Hover over an ordinary Markdown table and choose **Create live chart**. Folio inserts two HTML blocks below the table and leaves the table itself unchanged. One block lets you choose a column. The other plots numbers or counts occurrences of each text value. Edit a cell to watch the chart update as you type. Press **Escape** to cancel the edit.

Choose **Insert block → Live chart** to try the [trail example](../web/src/editor/live-chart.md). Use **Show source** on either block to customize it.

#### Filter text from a table

Copy the whole example into a note. The first widget sends the selected status to the second widget. The list updates when you change a status in the table or choose a different filter. You can put paragraphs or headings between the two widgets.

````markdown
| Task | Status |
| --- | --- |
| Pack lunch | Ready |
| Check the weather | Open |
| Charge the camera | Open |

```html-embed
<label>Show <select><option>All</option><option>Open</option><option>Ready</option></select></label>
<script>
  const filter = document.querySelector('select')
  filter.onchange = () => folio.publish('status', filter.value)
  folio.subscribe('status', value => { filter.value = value })
</script>
```

```html-embed table=previous
<ul></ul>
<script>
  const list = document.querySelector('ul')
  let rows = [], filter = 'All'
  function update() {
    list.replaceChildren()
    for (const [task, status] of rows) {
      if (filter !== 'All' && status !== filter) continue
      const item = document.createElement('li')
      item.textContent = task
      list.append(item)
    }
  }
  folio.watchTable(table => { rows = table?.rows ?? []; update() })
  folio.subscribe('status', value => { filter = value; update() })
</script>
```
````

#### Choose a table

Add `table=previous` to the opening `html-embed` fence to follow the nearest Markdown table above it. Use `table=1` for the first table in the note, `table=2` for the second, and so on. Only top-level tables count. The reference belongs to this HTML block. Adding or moving tables can change which one it reads.

For a stable name across moves, you can put `<!-- folio:table tasks -->` on its own line immediately above the table with no blank line in between. Live Preview shows **Shared table · tasks**. **Every direct HTML embed in the note** can then call `folio.watchTable('tasks', callback)`, including imported HTML files. Remove the marker in Source mode to stop sharing updates by name.

#### Widget API

- `folio.watchTable(callback)` sends the referenced table and subsequent changes as `{ headers, rows }`. Headers are an array of strings. Each row is another array of strings. Inline Markdown stays intact and escaped pipes become literal pipes. Use `Number()` for calculations and `textContent` to display text.
- The callback receives `null` if the table is missing, has a duplicate name or exceeds 64,000 UTF-16 units of source or 16,000 cells including headers.
- `folio.publish(name, value)` sets a channel to a small JSON value. `folio.subscribe(name, callback)` receives the latest value if one exists, then changes, including those from the same widget. This works even if the receiving widget loads later as you scroll. Both subscription methods return a function you can call to stop listening.
- Channel values belong to the open note in this browser tab. Leaving the note or reloading clears them. They never change the Markdown or sync to other devices.
- Table and channel names are case-sensitive. Start with an ASCII letter, followed by letters, digits, `-` or `_` up to 64 characters total. Tables and channels can use the same name. Each embed can watch 64 distinct inputs. A note can hold 64 channels, each up to 16,384 UTF-16 units of serialized JSON.

The `folio` API is available in `html-embed` blocks, standalone `srcdoc` blocks and HTML files embedded directly in the note. Only inline fences support `table=previous` and numbered inputs. Chat previews and standalone file viewers have no access. Widgets cannot write to the note.

### What previews can display

Previews load as you scroll. Hover over a block or focus it with the keyboard to reveal the controls at the top right. On touchscreens, tap a block to show them above it; that doesn't open the on-screen keyboard. HTML previews keep theirs visible. The comment icon comes first and the `</>` button toggles the Markdown source. Tables keep these buttons above the header so you can still edit cells and resize columns. The controls follow you down tall blocks. **Expand diagram** opens a [flowchart](#flowcharts) or a [sequence diagram](#sequence-diagrams) over the full page. Other diagrams get larger in their place: drag with the left mouse button to pan freely. **Fit diagram** resets the view. The wheel scrolls the page. HTML previews have a resize handle outside the scrollbar. Left-click an image or a Mermaid diagram to select it; a flowchart [opens for editing](#flowcharts) instead. Drag a picture that stands on its own line or in a gallery to move it: a line shows where it will land, a drop under a list item places it in that item, and Escape cancels. To move text, select it and drag the selection; hold Option on macOS or Ctrl elsewhere to copy it instead. Right-click and choose **Comment** to start a new discussion. Right-click an image and choose **Delete image** to remove it from the note, also inside a gallery, a table or HTML. The file itself stays until the [daily cleanup](#organize-and-navigate) finds that nothing links to it. **Copy image** puts the picture on the clipboard as a PNG, to paste into another app; for a picture from the web this works only if its site allows it. On resizable blocks, choose **Full width** to use the page margins or **Reset size** to return to the default. Opening comments keeps a wide table’s left edge and column widths in place. Scroll horizontally inside the block to see content beyond the right edge. The comment icon opens an existing discussion or starts one. Comments appear beside the preview on wide screens and in the comments panel on smaller screens. Code blocks, display formulas, embedded notes, attachments and interactive HTML previews also have comment icons. Use **Show source** to edit the markup; for an image, it is in the right-click menu. A formula has no such button: click it to [edit it](#start-with-a-note-or-bring-your-own). Double-click the non-interactive area of an HTML preview to edit its source. Down from the preceding line opens Mermaid at the first line of code. Choose **Hide source** or move the caret away to return to the preview.

To mark up a PNG, JPEG or WebP picture from the vault, choose the pen icon in its controls or right-click it and choose **Draw on image**. The picture opens over the page with the tools in a bar at the bottom. Draw with the pen or highlighter, add lines, arrows, rectangles, ellipses or text, and pick a color and line width. Shortcuts: V selects and moves marks, P pen, H highlighter, L line, A arrow, R rectangle, O ellipse, T text. With the select tool, click a mark to move, resize or rotate it with its handles, drag across the picture or Shift-click to select several, and press Delete to remove them. Choosing a color or width also changes the selected marks. Double-click a label, or click it with the text tool, to change it; Enter starts a new line and Escape finishes. While drawing, Shift keeps lines and arrows at 45° steps and makes squares and circles. With nothing selected, the trash icon deletes all marks. Escape or a click outside the picture closes it, and asks first if you have unsaved marks.

**Save** never changes the original. It adds a copy named like `photo-drawing.png` (JPEG stays JPEG, WebP becomes PNG) next to the note's other attachments. It also points the link at the copy, keeping its alt text and size, in one undoable edit. The copy keeps the marks and a reference to the original, so **Draw on image** on it later lets you change each mark again. There, **Show original** compares with the picture underneath. To go back to the untouched file, delete all marks and save. Each save adds a new file; delete older copies you no longer need.

AI can draw for you. Comment on a PNG or JPEG and ask, for example, “Draw a red arrow to the Export button” or “Box the highest bar and label it Peak”. It uses the same marks without the image model, so the rest of the picture stays exactly as it was and you can adjust each mark afterwards. Ask in the thread to move, recolor or remove them. See [Image comments](ai.md#image-comments).

Drag an edge or corner of a preview to resize it. Image and video corners keep the aspect ratio unless you hold Shift. Double-click a handle to reset. With the bottom-right handle focused, use the arrow keys to resize or Enter to reset. Sizes are saved in this browser, not written to Markdown.

Math uses strict KaTeX. Safe HTML such as `<details><summary>Notes</summary>Text</details>`, tables, `<kbd>`, `<mark>`, `<sup>` and `<sub>` can display. Outside isolated interactive previews, scripts, forms, frames, executable attributes and arbitrary styles aren't active. Sanitized SVG may look different from the original. These display restrictions don't sanitize the underlying file or a download.

Remote images load automatically. Their hosts can see your IP address. Prefer local attachments for offline or confidential work.

If a preview fails, switch to source to fix the syntax or split a large block. Preview limits are separate from file and upload limits. Text counts below are UTF-16 units, not bytes.

| Preview | Limit or fallback |
| --- | --- |
| Math / Mermaid | 4,096 per formula; 24,000 per diagram, 300 nodes, 400 edges, depth 32 |
| Table or HTML | 64,000 per table or HTML block |
| Embed / embedded note | 8,192 for embed syntax; 128,000 for the **whole target note**, even for one section |
| Nested content | Per rendered block: up to 12 embedded notes, 24 media items and 64 formulas or diagrams. Four nested note levels below the current note; cycles and exhausted note limits show an open link. |
| Renderer | Worker jobs time out after 5 seconds and reject output over 524,288 units. Complex markup can hit additional safety limits. |
| Local images / PDF | PNG, JPEG, GIF, WebP and AVIF up to 32 MiB; SVG up to 768 KiB with complexity checks; PDF up to 64 MiB, 15 seconds to load and 12 seconds per page. |

## Discuss a passage or ask AI

**One chat handles questions and changes.** Folio streams answers and shows activity during searches and edits. The assistant can search notes without a mention, open links, and [search the web when configured](ai.md#web-access). Ask “Create Projects/Brief.md from this note” or “Rename the planning folder to Roadmap.” File organization is on request. There is no approval step.

**Comments are for the assistant.** Posting one intentionally sends the request when AI is enabled and available. Offline comments still save as threads. The assistant uses the selected passage as the edit target.

Finish selecting text or code and choose **Comment**. Enter sends a message; Shift+Enter adds a line. Click away to close the input. Click the card or highlight to reply. Posted messages are read-only. Use the thread header to resolve the discussion, copy a link or delete the thread. You can also resolve an unattached comment. Search comments to find a resolved discussion and reopen it. When AI is configured and enabled, comments also request an AI reply. Comments belong to AI: when you turn AI off in Settings, Folio hides the **Comment** actions, comment icons and the comments panel. Paste a comment link into page chat to refer to that discussion. Comments are stored outside Markdown and travel with [Git checkpoints](git.md).

For a local PNG or JPEG, right-click the picture and choose **Comment**, or use its comment icon. With AI enabled, ask about the picture or request a change in the same input. The [chat model](ai.md#image-comments) sees the image and recent discussion. It draws simple marks such as arrows, boxes and labels itself. For an edit that repaints the picture, the image model gets the original and an editing instruction. Folio attaches the result as a new file, updates only this occurrence and links both copies in the discussion. Undo restores the original link. For a Mermaid diagram, describe the change in a normal comment to edit the diagram code.

Ask for a visual change in a comment or page chat, such as “Make all columns equal” or “Make the diagram 25% taller.” Layout changes stay in this browser and can be undone in the editor.

After a Markdown edit, expand **Edited** under the reply to see the Markdown removed and added in this session.

Open **Comments** at the top right to see the page's discussions. Select a passage and choose **Add comment** in the panel. **Search comments** finds quoted passages and messages, including resolved threads.

Click the bottom composer for page chat. Multiline drafts keep their height when you return to the note. Click **+** to browse commands while keeping your draft visible. To search in the prompt, type `/`. For example, type `/mod`, press Enter, filter the models and press Enter again. Escape cancels a search, restores your draft and keeps focus in chat.

When no AI provider is configured, page chat starts minimized unless you have saved a different preference. Hover over or focus the composer to see the chat controls. Choose **Expand chat** to grow the conversation upward, or **Expand prompt** to give your draft more height. Both stay anchored in place. **Open chat in right panel** keeps the conversation beside the note. Drag the panel’s left edge to resize it or focus the divider and press Left or Right. Double-click the divider to reset its width. In this panel, **Expand prompt** grows the input in place. **Minimize chat** turns either chat view into a small bubble. Click the bubble or press Ctrl/⌘ J to return to your draft.

To refer to specific passages, select text in the note or table and choose **Chat** or press Mod+J. Folio inserts a numbered reference at the prompt cursor. You can also type `@sel` and choose **Selection**. Repeat with another passage to write “Rewrite @selection:1 in the style of @selection:2.” Hover over a reference to preview its text or click to jump to it. Only the current selection stays highlighted. Earlier references remain in your draft. Remove a reference from the prompt to exclude it from the request. If the text or its position changed, select it again.

Select text to format it or use the same shortcuts as the note. Single backticks mark inline code. Inside an open triple-backtick fence, Enter adds a line; close the fence before sending. Otherwise Enter sends and Shift+Enter adds a line. **Expand prompt** gives a multiline draft more space. The current page is available by default. Use `@` for additional context or drop files anywhere in chat. Validated edits apply automatically; use Undo in the editor or restore a version.

See [AI and data sharing](ai.md) for model configuration, scope and recovery.

## Mobile and offline work

Open **Settings → Appearance** to choose the theme, editor font size (Default or 12–24 px) and content width. The size applies in both Live Preview and Source. These preferences and the AI on/off switch are saved per vault in this browser. Under **AI**, review all enabled models and thinking levels. Choose **Manage models** to change the workspace defaults, or **Refresh models** to fetch the latest catalog. Drag the sidebar separator to resize it. On small screens, swipe the file tree or a panel away, or tap outside it.

**Keep me signed in** is on by default. Notes and attachments download automatically; the cache is **not encrypted**. On a shared device, uncheck it to keep work only in memory until synced. Use **Export pending work** on a sync error before clearing data. See [sync and recovery](sync.md).

## Compare and recover versions

Open **Version history** beside Comments, or from **Page actions** on a phone. Selecting a timestamp previews the saved note with its properties and leaves the current draft untouched. Versions are listed by day. Each one shows the first thing that changed and says when the edit came from outside Folio, from Git or over MCP. Saves less than 10 minutes apart are grouped. Expand **earlier saves** to inspect each one. **Older versions** loads another page.

1. Select a version. **Source** shows its Markdown. **Compare** shows what applying it would remove and add to your current text. **Back** returns to your draft. For an attachment, use **Page actions → Version history**.
2. If offered, toggle **Review automatic merge · alternative** to compare the competing text. Keep the note open to restore that alternative.
3. Choose **Apply version** to make the selected content active and start a branch. Later edits continue on that branch. You can follow the branch link back to its starting version or reopen another branch. Wait for **Synced** before changing devices.

File revisions are separate from automatic Git checkpoints. See [Git and full-volume recovery](git.md) for remote replication and backups.
