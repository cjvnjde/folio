---
title: Text and formatting
description: Format text in Folio with the slash menu, the selection toolbar, shortcuts or Markdown, including callouts, footnotes and collapsible blocks.
---

## Four ways to format

- **Type `/`** at the start of a line or after a space, then a few letters: `/h2`, `/todo`, `/table`, `/tip`, `/emoji`.
  - Choose **Emoji** to open the emoji picker at the caret, with your recent choices at the top. Or keep typing after `/emoji `, such as `/emoji rocket`, to pick from recent and matching emoji right in the menu.
- **Select text** for a toolbar with text types, alignment, bold, text and highlight colors, links and more.
- **Use shortcuts**, such as <kbd>Ctrl/⌘</kbd> <kbd>B</kbd>. Here are [all of them](../organize/shortcuts.md).
- **Type Markdown**, such as `**bold**` or `- ` for a list.

![A selected phrase with the toolbar above it](../images/selection.webp)

Right-click a table, a picture, a diagram or another block to comment on it, copy its Markdown or delete it.

### Write Markdown yourself

In Live Preview, [Markdown](#markdown-that-folio-knows) becomes formatting as soon as it is complete:

- **In a sentence**, with the last mark: `` `code` `` or `**bold**`. A first mark that you add later counts too.
- **At the start of a line**, with the space: `# `, `- `, `1. `, `[] ` for a task or `> `.
- **For a block of code**, with the third backtick: ```` ``` ````. Write a language, such as `python`, and press <kbd>Enter</kbd> to choose it. The end of the block is there already. If you type it as well, you go on below the block.
- **For a line across the note**, with the third dash: `---`.
- **For arrows and signs**, with a space before and after: `->` `<-` `=>` `<=` `>=` `!=` `~=` `+-` become → ← ⇒ ≤ ≥ ≠ ≈ ±.

**To keep the characters**, press <kbd>Backspace</kbd> right after they change, or undo. They come back and stay as they are. You can also type a backslash in front of them, such as `` \` ``. For Markdown marks, the file then has a backslash there, as usual, and Live Preview hides it. To format the text after all, delete one of the marks and type it again.

Switch to **Source** with <kbd>Ctrl/⌘</kbd> <kbd>E</kbd> to write the Markdown of the file itself. Nothing changes there while you type. `/` is an ordinary character there. Use the buttons at the top instead: headings and lists, alignment, and the plus for other blocks.

To see the Markdown around the caret in Live Preview, turn on **Settings → Editor → Reveal Markdown on focus**. It also counts for the cells of a table.

## Lists and tasks

<kbd>Enter</kbd> starts the next item, and <kbd>Enter</kbd> on an empty one ends the list. <kbd>Tab</kbd> moves an item under the one above, and <kbd>Shift</kbd> <kbd>Tab</kbd> moves it back. Numbers correct themselves. Click the box of a task to check it.

At the start of an item, <kbd>←</kbd> puts the caret in front of its box, bullet or number. <kbd>Backspace</kbd> there removes an empty line above the item, and <kbd>Enter</kbd> adds one.

## Add a line between blocks

Click to the right of a block, and the caret stands after it. <kbd>Enter</kbd> adds a line below, also between two blocks that touch. That works for code, callouts, tables, equations, diagrams, pictures and files. When a picture is selected, <kbd>Enter</kbd> goes on below it.

After a list or a quote, press <kbd>Enter</kbd> twice. Under a collapsible block, click the empty line.

## Move blocks

Select what you want to move, then drag the selection to its new place. A blue line shows where it lands. That works with text and with everything else on a page: tables, pictures, diagrams, callouts, or several of them at once.

- **Into a frame:** drop it between the lines of a callout, a list or a collapsible block. Rest on a closed block for a moment and it opens.
- **Without the mouse:** <kbd>Alt</kbd> <kbd>↑</kbd> and <kbd>Alt</kbd> <kbd>↓</kbd> (<kbd>⌥</kbd> on a Mac) move what is selected, or the paragraph with the caret.
- **Changed your mind:** <kbd>Escape</kbd> cancels while you drag, and <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> puts it back.

Diagrams, charts, dynamic views, HTML, equations of several lines and other collapsible blocks can go into a collapsible block, but not into a callout or a list. Folio would only show their code there.

## Callouts

A callout puts a few lines in a colored frame. Type `/note`, `/tip`, `/important`, `/warning` or `/error`.

![Three callouts, with the menu to change the type of the first one](../images/callouts.webp)

Type a title of your own or leave it, and press <kbd>Enter</kbd> to write the text. Click the icon to change the type. <kbd>Enter</kbd> on an empty line ends the callout, and <kbd>Backspace</kbd> at the start of the title removes only the frame.

In the file, it is a quote that GitHub and Obsidian know too:

```markdown
> [!WARNING] Hot pan
> Use a cloth.
```

> [!NOTE]
> GitHub shows a frame only for `NOTE`, `TIP`, `IMPORTANT`, `WARNING` and `CAUTION` without a title of your own. Others are an ordinary quote there.

## Footnotes

Type a space and `/footnote` after a word. The number goes right behind the word, without the space. A small box opens for the text: <kbd>Enter</kbd> saves it, <kbd>Escape</kbd> cancels.

![A footnote open in a small box beside its number](../images/footnote.webp)

Rest the mouse on a number to read the footnote, and click it to change it. Empty the box to remove the footnote.

## Collapsible text

Hover over a heading and click the arrow beside it to hide everything below it.

For text that should be out of the way, type `/collapsible`. It has a title and can hold anything: lists, tables, pictures or code.

Rest the mouse on the title of something collapsed for a quick look at what is inside. The preview closes as soon as the mouse moves.

What you open or close is the same on all your devices, and changes nothing in the file. You can also ask [the assistant](../ai/chat.md): “Collapse everything but the budget”.

## Code

Type `/code` or ```` ``` ```` for a block. Choose the language at its top, and copy the code with the button beside it, which stays in view while you scroll. For code in a sentence, type it between two backticks or use <kbd>Ctrl/⌘</kbd> <kbd>`</kbd>.

A block with more than 20 lines shows only the first ones. Click **Show all** below them to open it, and **Show less** to make it short again. It also opens when you move the caret on into it, or when a search or a comment leads there. The copy button always takes all of the code, and a PDF or a print has all of it. What you opened stays open on all your devices, and nothing changes in the file.

## Paste

Text from a website or a document keeps its headings, lists, links and text styles. That includes Google Docs, with its checklists, highlights and tables: text in a monospaced font becomes code there, and fonts and text colors are left out. Cells from a spreadsheet become a [table](tables.md) with the first row as its header. Press <kbd>Ctrl/⌘</kbd> <kbd>Shift</kbd> <kbd>V</kbd> to paste only the plain text.

In a code block, a formula or the properties, text is always pasted as it is, and so is code from a code editor.

Several lines that you paste into a list item, a quote or a callout stay in it.

## Markdown that Folio knows

| Write | You get |
| --- | --- |
| `# Title` to `###### Title` | Headings |
| `**bold**`, `*italic*`, `~~gone~~`, `==marked==` | **Bold**, *italic*, crossed out, highlighted |
| `- item`, `1. item`, `- [ ] task` | Lists and tasks |
| `> quote`, `---` | A quote, a line |
| `` `code` `` | `code` |
| `$n^2$` | An [equation](equations.md) in a sentence |
| `$$`, the formula and `$$`, each on its own line | An equation of its own |
| `[^1]` and `[^1]: Text` | A footnote |
| `<div align="center">` … `</div>` | Centered or right-aligned text and blocks |
| `<span style="color:#c43343">text</span>` | Colored text (adapts to light and dark) |
| `<mark style="background:#dcebff">text</mark>` | Colored highlight (yellow uses `==text==`) |
| `%%hidden%%`, only in Source | A remark that shows as dots |

In Source, simple HTML such as `<kbd>`, `<mark>`, `<sub>` and `<details>` works too. In a sentence, `H<sub>2</sub>O` stays in its line: double-click the small number, or tap it on a phone, to edit its HTML. Put a backslash before a character that should stay as it is.

> [!CAUTION]
> Text in `%%…%%` is hidden on the page, but it is still in the file.
