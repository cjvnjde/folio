---
title: Keyboard shortcuts
description: All keyboard shortcuts of Folio for writing, searching, diagrams, the file tree and the chats, how to change them, and how to turn on Vim keys.
---

**Mod** is <kbd>⌘</kbd> on a Mac and <kbd>Ctrl</kbd> on other computers. The tables show the keys that Folio starts with. Those for [tables](../write/tables.md), for [drawing on a picture](../write/pictures.md#crop-and-draw-on-a-picture) and for a [canvas](../write/canvases.md) are on their own pages.

## Change the keys

**Settings → Shortcuts** lists the commands of the app, of the text and of its blocks. Search for a name or for keys, such as `Ctrl+K`.

![The shortcuts in the settings: a search field and a list of commands with their keys. The new keys for Chat are used by another command, and the buttons beside it are Use it here and Cancel](../images/shortcuts.webp)

1. Click the keys of a command.
2. Press the new ones. Escape cancels.
3. If another command has them, choose **Use it here** to take them away from it.

The arrow beside a command brings its first keys back. Tooltips and menus show the new keys at once.

- **Possible** are keys with <kbd>⌘</kbd>, <kbd>⌃</kbd> or <kbd>Ctrl</kbd>, or with <kbd>Alt</kbd> if they don't type a character, and F1 to F24.
- **Fixed** are the keys for writing, such as Enter, Tab and the arrows, copy and paste, undo and redo, and all keys inside a diagram, a table, the file tree and the list of chats.
- **Not possible** are keys that the browser or the system has for itself, such as Mod+N, Mod+T and Mod+W. Some browsers have more of them. If nothing happens when you press yours, choose others.

Your keys count for all your devices. Choose some that are free in all the browsers that you use. A phone has no **Shortcuts** in its settings.

## Everywhere

These also work while you write a title or a chat message.

| Keys | Action |
| --- | --- |
| Mod+K without a selection, Mod+O or Mod+Shift+F | Search the vault |
| Mod+Shift+O | New note |
| Mod+J | Go to the chat, with the selected text of the note or of the open file |
| Mod+E | Switch between Live Preview and Source |
| Mod+. | Show or hide the sidebar |
| F2 | Rename the note |
| Mod+S | Save and sync now |
| Escape | Close a menu or panel, or go back to the note |

## Write

| Keys | Action |
| --- | --- |
| Mod+B, Mod+I, Mod+U | Bold, italic, underline |
| Mod+Shift+X | Cross out |
| Mod+Shift+H | Highlight |
| Mod+K with selected text | Link |
| Mod+` | Code |
| Mod+Alt+1, 2, 3 | Heading |
| Mod+Alt+0 | Plain text |
| Mod+Shift+7, 8, 9 | Numbered list, bulleted list, checklist |
| Mod+Shift+. | Quote |
| Tab, Shift+Tab | Move an item in or out. In a template, go to the next or previous blank |
| Tab with [suggested words](../write/suggested-words.md) after the caret | Take them. ⌥→, elsewhere Ctrl+→, takes one word, and Escape hides them |
| Alt+Up, Alt+Down | [Move the paragraph or the selected blocks](../write/formatting.md#move-blocks) |
| Mod+A | Select all the text. In Source, the [properties](../write/properties-and-views.md#properties) too |
| Mod+Z, Mod+Shift+Z | Undo, redo |
| Backspace right after [typed Markdown](../write/formatting.md#write-markdown-yourself) became formatting | Bring the characters back and keep them |
| Enter after a language at the start of new code | Choose it |
| Mod+Shift+V | Paste as plain text |
| Mod+Alt+M | Comment on the selected text |
| Shift+right-click | Open the menu of the browser in place of Folio's |

## Find and jump

| Keys | Action |
| --- | --- |
| Mod+F | Find in the note |
| Mod+G or F3, with Shift for back | Next match |
| Mod+Alt+G | Go to a line |
| Mod+Enter with the caret on a link, a tag, a footnote or an equation | Open it |
| ⌘⌥[ and ⌘⌥], elsewhere Ctrl+Shift+[ and Ctrl+Shift+] | Collapse or expand the section, or a long block of code |

## In an open file

These work in a [PDF, a table, a sheet, a text file or a canvas](../ai/files.md) that is open over the note or on its own page.

| Keys | Action |
| --- | --- |
| Mod+F | Find in a PDF, a sheet or a text file |
| Mod+Z | Undo a change, or the last quote from a PDF |
| Mod+Shift+Z | Redo a change |
| Escape | Go back to the note below it |

## In a diagram

| Keys | Action |
| --- | --- |
| Mod+Enter with the caret beside it | Edit the diagram |
| Tab | Go to the next part |
| Arrow keys, with Shift for bigger steps in a flowchart | Move the selected part |
| Enter or F2 | Write in it |
| Mod+Enter | Add the next box or message |
| Delete | Delete it |
| Mod+Z, Mod+Shift+Z | Undo, redo |
| Escape | Select nothing, then close the diagram |

## In the file tree

| Keys | Action |
| --- | --- |
| Up, Down, Home, End, or the first letters of a name | Go to a file |
| Right, Left | Open or close a folder |
| Alt+Right or Alt+Down | Focus the folder |
| Alt+Left or Alt+Up | Go up to the parent folder |
| Enter or Space | Open the file |
| F2 | Rename |
| Alt+M | Move |
| Delete or Backspace | Move to the trash |
| Shift+Up, Shift+Down | Select several files |
| Mod+A | Select all files |
| Escape | Select none |
| Shift+F10 | Open the menu |

In **Pinned** and **Recent**, the keys to open, rename, move and delete a file work too.

## In the list of chats

| Keys | Action |
| --- | --- |
| Up, Down, Home, End | Go to a chat |
| Enter or Space | Open the chat |
| F2 | Rename |
| Delete or Backspace | Delete |
| Shift+F10 | Open the menu |

F2, Delete and Backspace also work in the menu behind the title of a note's chat.

## Vim keys

Set [`VIM_MODE=true`](../reference/settings.md#look-and-editing) on the server and restart it. Notes, text files and code files then open in Normal mode. `:w` saves and syncs. Titles and the chat work as usual.
