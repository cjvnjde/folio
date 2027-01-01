---
title: Version history
description: See earlier versions of a note in Folio, compare them with the current text, and go back without losing newer edits.
---

Folio keeps the earlier versions of every note. Choose **Version history** in the menu next to the name of the note.

![A comparison of an earlier version with the current text, and the list of versions](../images/history.webp)

1. **Choose a version** to look at it as a **Page**, or as **Source** to see its Markdown. Your current text doesn't change.
2. **Compare** shows what would go and what would come back, and starts at the first change. If the two texts differ too much for that, it says so and shows the version without marks.
3. **Restore** makes it the current text.

Going back loses nothing. The newer edits stay in the list as a branch of their own, and you can return to them in the same way.

Pictures and files that the version shows come back with it, even if they are [in the trash](files-and-search.md#files-that-no-note-mentions) because no note used them any more. A file that you deleted yourself stays there until you restore it.

Edits that are less than ten minutes apart are in one group. Open **earlier saves** to see each. A label shows when you didn't make a change yourself: **Edited by AI**, **Automation**, **Not used in any note** when Folio moved a file to the trash, or that it came from outside of Folio, from Git or from an agent.

## Pictures, tables and other files

Files have versions too:

| File | How to go back |
| --- | --- |
| A picture, a sound or a video | [Show it as a link](../write/text-files.md#preview-or-link), put the caret in the link and press <kbd>Ctrl/⌘</kbd> <kbd>Enter</kbd>. The file then has a page of its own, with **Version history** in the menu next to its name. **Download** saves a version, and **Restore** goes back to it |
| A [sheet](../write/sheets.md), a [canvas](../write/canvases.md), a [table, text or code](../write/text-files.md), or a PDF | Open it [on a page of its own](../ai/files.md#open-a-file), which has the same menu. Or ask the [assistant](../ai/chat.md): “Which versions does trails.csv have?”, then “Go back to the one from yesterday” |

## When two devices changed the same words

Folio combines changes from several devices by itself. If both changed the same words, the later change wins. A notice above the note then has **Review automatic merge**, which opens the history. Choose the merged version and check **Show the other text**. **Restore** brings it back.

## How long are versions kept?

As long as the note is there. They are deleted together with it, 30 days after you move it to the trash, or when you choose **Clear trash**.

> [!NOTE]
> The history is on the server, so you need a connection to see it. It is part of a [full backup](../maintain/back-up.md), but not of a copy in Git.
