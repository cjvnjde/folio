---
title: Keyboard shortcuts
description: All keyboard shortcuts of Folio for writing, searching, tables, diagrams, the file tree and the chats, and how to turn on Vim keys.
---

**Mod** is <kbd>⌘</kbd> on a Mac and <kbd>Ctrl</kbd> on other computers.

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
| Mod+K with selected text | Link |
| Mod+` | Code |
| Mod+Alt+1, 2, 3 | Heading |
| Mod+Alt+0 | Plain text |
| Mod+Shift+7, 8, 9 | Numbered list, bulleted list, checklist |
| Mod+Shift+. | Quote |
| Tab, Shift+Tab | Move an item in or out. In a template or a saved prompt, go to the next or previous blank |
| Alt+Up, Alt+Down | [Move the paragraph or the selected blocks](../write/formatting.md#move-blocks) |
| Mod+Z, Mod+Shift+Z | Undo, redo |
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

These work in a [PDF, a table, a text file or a canvas](../ai/files.md) that is open over the note.

| Keys | Action |
| --- | --- |
| Mod+F | Find in a PDF or a text file |
| Mod+Z | Undo a change, or the last quote from a PDF |
| Escape | Go back to the note |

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
| Escape | Close the diagram |

## In the file tree

| Keys | Action |
| --- | --- |
| Up, Down, Home, End, or the first letters of a name | Go to a file |
| Right, Left | Open or close a folder |
| Enter or Space | Open the file |
| F2 | Rename |
| Alt+M | Move |
| Delete or Backspace | Move to the trash |
| Shift+Up, Shift+Down | Select several files |
| Mod+A | Select all files |
| Escape | Select none |
| Shift+F10 | Open the menu |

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

Set [`VIM_MODE=true`](../reference/settings.md#look-and-editing) on the server and restart it. Notes then open in Normal mode. `:w` saves and syncs. Titles and the chat work as usual.
