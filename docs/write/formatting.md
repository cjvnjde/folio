---
title: Text and formatting
description: Format text in Folio with the slash menu, the selection toolbar, shortcuts or Markdown, including callouts, footnotes and collapsible blocks.
---

## Three ways to format

- **Type `/`** at the start of a line or after a space, then a few letters: `/h2`, `/todo`, `/table`, `/tip`.
- **Select text** for a toolbar with bold, links and more.
- **Use shortcuts**, such as <kbd>Ctrl/⌘</kbd> <kbd>B</kbd>. Here are [all of them](../organize/shortcuts.md).

![A selected phrase with the toolbar above it](../images/selection.webp)

Right-click a table, a picture, a diagram or another block to comment on it, copy its Markdown or delete it.

In Live Preview, Markdown characters that you type stay as they are: `**` is just two stars there. To write Markdown yourself, switch to **Source** with <kbd>Ctrl/⌘</kbd> <kbd>E</kbd>. The plus at the top has the blocks of the slash menu there, because `/` is an ordinary character in Markdown. If you want to see the characters around the caret while you write, turn on **Settings → Reveal Markdown on focus**.

## Lists and tasks

<kbd>Enter</kbd> starts the next item, and <kbd>Enter</kbd> on an empty one ends the list. <kbd>Tab</kbd> moves an item under the one above, and <kbd>Shift</kbd> <kbd>Tab</kbd> moves it back. Numbers correct themselves. Click the box of a task to check it.

At the start of an item, <kbd>←</kbd> puts the caret in front of its box, bullet or number. <kbd>Backspace</kbd> there removes an empty line above the item, and <kbd>Enter</kbd> adds one.

## Move blocks

Select what you want to move, then drag the selection to its new place. A blue line shows where it lands. That works with text and with everything else on a page: tables, pictures, diagrams, callouts, or several of them at once.

- **Into a frame:** drop it between the lines of a callout, a list or a collapsible block. Rest on a closed block for a moment and it opens.
- **Without the mouse:** <kbd>Alt</kbd> <kbd>↑</kbd> and <kbd>Alt</kbd> <kbd>↓</kbd> (<kbd>⌥</kbd> on a Mac) move what is selected, or the paragraph with the caret.
- **Changed your mind:** <kbd>Escape</kbd> cancels while you drag, and <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> puts it back.

Diagrams, charts, dynamic views, HTML and equations of several lines can go into a collapsible block, but not into a callout or a list. Folio would only show their code there.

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

Type `/footnote` right after a word. A small box opens for the text: <kbd>Enter</kbd> saves it, <kbd>Escape</kbd> cancels.

![A footnote open in a small box beside its number](../images/footnote.webp)

Rest the mouse on a number to read the footnote, and click it to change it. Empty the box to remove the footnote.

## Collapsible text

Hover over a heading and click the arrow beside it to hide everything below it.

For text that should be out of the way, type `/collapsible`. It has a title and can hold anything: lists, tables, pictures or code. What you open or close is remembered in this browser and changes nothing in the file.

## Code

Type `/code` for a block. Choose the language at its top, and copy the code with the button beside it. For code in a sentence, use <kbd>Ctrl/⌘</kbd> <kbd>`</kbd>.

## Paste

Text from a website or a document keeps its headings, lists and links, as Markdown. A table, or cells that you copy from a spreadsheet, become a [table](tables.md) with the first row as its header. Press <kbd>Ctrl/⌘</kbd> <kbd>Shift</kbd> <kbd>V</kbd> to paste the plain text only. In a code block, a formula or the properties, text is always pasted as it is, and so is code that you copy from a code editor.

## Spelling

Folio underlines words that may be wrong. Right-click one and choose the right word at the top of the menu. This works offline too, and what you write never leaves your device for it.

| If you want… | Do this |
| --- | --- |
| Folio to know a name or a special word | Right-click it and choose **Add to dictionary**. It counts for all your devices. **Remove from dictionary** takes it back |
| Other languages | Choose one or more under **Settings → Languages to check**. At first, these are the languages of your browser |
| No underlines | Turn off **Settings → Check spelling** |

Code, addresses, tags, properties and words in capitals are not checked.

There are dictionaries for English, Dutch, French, Polish, Portuguese, Russian and Spanish. For another language, take all of them out of **Languages to check**. Then your browser checks the spelling, with the languages of its own settings: hold <kbd>Shift</kbd> and right-click a word for its suggestions.

On a phone or a tablet, the device checks the spelling. Tap an underlined word there.

## Markdown that Folio knows

| Write in Source | You get |
| --- | --- |
| `# Title` to `###### Title` | Headings |
| `**bold**`, `*italic*`, `~~gone~~`, `==marked==` | **Bold**, *italic*, crossed out, highlighted |
| `- item`, `1. item`, `- [ ] task` | Lists and tasks |
| `> quote`, `---` | A quote, a line |
| `` `code` `` | `code` |
| `$n^2$` and `$$…$$` | [Equations](equations.md) |
| `[^1]` and `[^1]: Text` | A footnote |
| `%%hidden%%` | A remark that shows as dots |

Simple HTML such as `<kbd>`, `<mark>`, `<sub>` and `<details>` works too. Put a backslash before a character that should stay as it is.

> [!CAUTION]
> Text in `%%…%%` is hidden on the page, but it is still in the file.
