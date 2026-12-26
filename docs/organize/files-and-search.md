---
title: Files and search
description: Organize notes in folders, move and rename them without breaking links, find anything in your vault, export a note as PDF, and recover deleted files.
---

Your **vault** is the folder with all your notes. The sidebar shows it as a tree under **Files**. With an [AI service](../ai/set-up.md), **Chats** beside it lists your [chats](../ai/chat.md#find-a-chat-again).

## Go back to a recent note

**Recent** above your files has the last few notes that you opened on this device, or that changed anywhere: on another device, or by an assistant. The list stays still while you read or write: a note moves to the top when you leave it for another one. Choose the word **Recent** to hide or show the list.

For more of them, press <kbd>Ctrl/⌘</kbd> <kbd>K</kbd>. Before you type, the search lists all your other notes, the most recent first. <kbd>Enter</kbd> opens the first one, so the two keys take you back and forth between two notes.

## Work with files

Right-click a file or folder for its menu. On a touchscreen, press and hold it.

![The menu of a note in the tree, with Rename, Duplicate, Copy path, Copy link, Download Markdown and Move to trash](../images/file-menu.webp)

- **Move:** drag it to another folder. With the keyboard, press <kbd>Alt</kbd> <kbd>M</kbd>.
- **Rename:** press <kbd>F2</kbd>, or change the title of the note. It saves when you click elsewhere or press <kbd>Enter</kbd>. <kbd>Esc</kbd> leaves it as it was.
- **New folder:** open the menu with the three dots above the files. For a folder inside another one, right-click that one.
- **Project:** a folder with a note named **Project** tells the assistant what your work in it is about. Right-click the folder and choose **Make a project**, see [Projects](../ai/projects.md).
- **Sort:** choose **Sort by last edit** in the menu with the three dots. Folders stay on top, by name. This device remembers your choice.
- **Select several:** <kbd>Ctrl/⌘</kbd>-click adds one, <kbd>Shift</kbd>-click a range. Then drag them, or delete them together.

Links in your other notes follow when you move or rename a file.

Names can't have a slash, a backslash, a colon or a dot at the start.

## Search

Press <kbd>Ctrl/⌘</kbd> <kbd>K</kbd> or choose **Search**.

![The search with notes that contain the word ridge](../images/search.webp)

It finds notes, folders and [chats](../ai/chat.md#find-a-chat-again), and looks at names first, then at the text. Type a few words in any order: `risotto lemon` also finds **Lemon risotto**. Small typing mistakes in the names and texts of notes are fine. Letters such as `ü` can be saved in two ways that look the same, and the search finds both.

- **New note:** when nothing matches, press <kbd>Enter</kbd> to create a note with that name.
- **Tags:** type `#` to search by [tag](../write/links-and-tags.md#tags).

To search only the open note, press <kbd>Ctrl/⌘</kbd> <kbd>F</kbd>. The arrow beside the field opens **Replace**.

## Find your way in a long note

Open the menu next to the name of the note, at the top, and choose **Contents**. It lists the headings and marks where you are.

## Take notes out

The same menu has:

- **Copy as Markdown** and **Download Markdown** for the text
- **Export as PDF** to send the note to someone who has no Folio, or to print it
- **Download ZIP** for the note with its pictures and files, and the notes that it links to

For all notes at once, [copy the folder from the server](../install/docker.md#where-are-my-notes).

### Export as PDF

Folio makes the PDF on your device and saves it with the title of the note as its name. On a phone, choose the app that gets it. It works offline too, with the pictures and files that are on your device.

The PDF has the title and everything that the note shows, on white A4 pages, also when Folio is dark. Text can be selected, and links to websites work. Footnotes are at the end.

Some things are different on paper:

| In the note | In the PDF |
| --- | --- |
| Properties, comments and chats | Nothing. Nobody else sees them |
| Links to other notes | Only their text. The address of your Folio is not in the file |
| Sound, videos and [interactive HTML](../write/interactive-html.md) | Their name. A video of a website has a link |
| A picture of a website that doesn't allow copying | A link to it |
| A PDF | Its first page |
| Parts that are folded, such as details | Open |

Very long files are cut, see [Limits](../reference/limits.md#size).

## Trash

Deleted files are in the trash can at the bottom of the sidebar, **Trash**, for **30 days**. Until then you can restore them. What you deleted last is at the top, with the day. In a long list, type a few words of the name or folder to find something. **Clear trash** deletes all of them at once, for good, together with their versions and chats.

A folder can hold files that Folio doesn't show, such as hidden ones that another program made. Folio never deletes those. When you move such a folder to the trash or rename it, it stays on the disk with these files, and Folio no longer lists it.

### Files that no note mentions

Once a day, Folio moves pictures and other files there that no note mentions. A comment, a chat and a note in the trash count as mentions too.

- Such a file comes back by itself when you mention it again, undo the edit that removed it, or [go back to a version](version-history.md) that shows it.
- As long as an earlier version of a note shows it, it stays in the trash, even for more than 30 days. Only **Clear trash** deletes it earlier.
- A file that you restore from the trash stays for at least 30 days, even without a mention.
