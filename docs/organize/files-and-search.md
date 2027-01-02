---
title: Files and search
description: Organize notes in folders, move and rename them without breaking links, find anything in your vault, and get deleted files back.
---

Your **vault** is the folder with all your notes. The sidebar shows it as a tree under **Files**. With an [AI service](../ai/set-up.md), **Chats** beside it lists your [chats](../ai/chat.md#find-a-chat-again).

## Go back to a recent note

**Recent**, above your files, has the last notes that you opened on any device, or that an assistant changed. The list is hidden at first: choose the word **Recent** to show or hide it.

For more of them, press <kbd>Ctrl/⌘</kbd> <kbd>K</kbd>. Before you type, the search lists all your notes, the most recent first. <kbd>Enter</kbd> opens the first one, so these keys take you back and forth between two notes.

## Open several notes in tabs

Open any note or file in a new tab by middle-clicking it, <kbd>Alt</kbd>-clicking it, or right-clicking it in the sidebar and choosing **Open in new tab**. Links from a chat in the right panel open in tabs too.

- **Close a tab:** click its cross, middle-click it, or right-click it for **Close tab**, **Close other tabs** and **Close tabs to the right**.
- **See its folder:** rest the mouse on a tab, hover over the note's title, or open the **…** menu at the top right. Clicking the folder reveals it in the sidebar.

## Pin what you work on

Right-click a file or folder and choose **Pin**. It then stays in the list **Pinned**, above your recent notes, until you unpin it. The list is there only while something is pinned, and it is the same on all your devices.

- **Sort the list:** drag a row up or down. On a touchscreen, drag it by its icon. With the keyboard, press <kbd>Alt</kbd> <kbd>↑</kbd> or <kbd>Alt</kbd> <kbd>↓</kbd>.
- **Unpin:** choose the crossed-out pin that shows when the mouse is over the row, or **Unpin** in its menu.
- **Folders** open in the tree when you choose them.

**Recent** leaves out what is pinned. Choose the word **Pinned** to hide or show the list.

## Work with files

Right-click a file or folder for its menu. On a touchscreen, press and hold it.

![The menu of a note in the tree, with Rename, Duplicate, Copy path, Copy link, Download Markdown, Pin, Hide and Move to trash](../images/file-menu.webp)

- **Move:** drag it to another folder. On a touchscreen, drag it by its icon. With the keyboard, press <kbd>Alt</kbd> <kbd>M</kbd>.
- **Rename:** press <kbd>F2</kbd>, or change the title of the note. It saves when you click elsewhere or press <kbd>Enter</kbd>. <kbd>Esc</kbd> leaves it as it was.
- **New folder:** open the menu with the three dots above the files. For a folder inside another one, right-click that one.
- **Project:** choose **Make a project** in the menu of a folder to tell the assistant [what your work in it is about](../ai/projects.md), or **New chat** to start a [chat in that folder](../ai/projects.md#chat-in-a-folder).
- **Say what it is for:** write a [description](../write/properties-and-views.md#say-what-a-note-or-folder-is-for), and it shows while the mouse rests on the file or folder.
- **Sort:** choose **Sort by last edit** in the menu with the three dots. Folders stay on top, by name.
- **Select several:** <kbd>Ctrl/⌘</kbd>-click adds one, <kbd>Shift</kbd>-click a range. Then drag or delete them together. <kbd>Alt</kbd> <kbd>M</kbd> moves all of them too.
- **Focus on one folder:** right-click a folder and choose **Focus folder** (or press <kbd>Alt</kbd> <kbd>→</kbd>, or <kbd>Alt</kbd>-click it) to make it the temporary root of the tree. New notes and folders go inside it, and the bar above the tree lets you step back up, jump to any parent folder, or drag files out to a parent. Choose **Show all files** (or press <kbd>Alt</kbd> <kbd>←</kbd>) to leave it.
- **Long names and deep folders:** the tree scrolls sideways when names extend past the sidebar while **Pinned**, **Recent** and row buttons stay in reach. Scroll with a trackpad, <kbd>Shift</kbd> and the mouse wheel, or the arrows that appear at the bottom corners on hover.
- **Find your place:** in the menu with the three dots, **Reveal active file** shows the open note in the tree, and **Collapse all** closes all folders (or those inside the focused folder).

Links in your other notes follow when you move or rename a file, and pictures there keep the size that you gave them.

Names can't have a slash, a backslash, a colon or a dot at the start.

## Hide files and folders

To clear the sidebar of what you rarely need, such as finished work, right-click a file or folder and choose **Hide**. A folder hides everything in it. Nothing moves on the disk, links go on working, and the file is hidden on all your devices.

- **See what is hidden:** choose **Show hidden** in the menu with the three dots above the files. Hidden files are pale then, and the three dots are blue.
- **While a hidden note is open:** only that note and its hidden folders appear pale in the sidebar so you can see where you are, without showing other hidden files.
- **Bring something back:** right-click it there and choose **Unhide**. A file in a hidden folder comes back together with that folder.
- **Search and links** still find hidden notes, after all others. When you choose a hidden folder in the search, **Show hidden** turns on.
- **The assistant** reads hidden notes like any other.

Folio itself hides folders that only have attachments, usually called `assets`, [project notes](../ai/projects.md), and the root `Skills` and `Automations` folders. You see them with **Show hidden** too, and can unhide any of them.

## Search

Press <kbd>Ctrl/⌘</kbd> <kbd>K</kbd> or choose **Search**.

![The search with notes that contain the word ridge](../images/search.webp)

It finds notes, folders and [chats](../ai/chat.md#find-a-chat-again), and looks at names first, then at the text. What shows first depends on the sidebar tab: **Files** puts notes and folders first with matching **Chats** below, and **Chats** starts with recent chats and puts matching chats first with **Notes** below. Type a few words in any order: `risotto lemon` also finds **Lemon risotto**. Small typing mistakes are fine.

It also looks into PDF, Word, Excel, PowerPoint, EPUB and Jupyter files. A result says on which page, slide or sheet, or in which chapter it is. The file opens there, with your words marked. Without a connection, the search finds these files only by their names.

- **New note:** when nothing matches, press <kbd>Enter</kbd> to create a note with that name.
- **Tags:** type `#` to search by [tag](../write/links-and-tags.md#tags).
- **Related:** below these results, the search can show what is about the same, in other words or another language. Your AI service does this once you [choose a model for it](../ai/set-up.md#vault-search-and-semantic-indexing).

To search only the open note, press <kbd>Ctrl/⌘</kbd> <kbd>F</kbd>. The arrow beside the field opens **Replace**.

## Find your way in a long note

Open the **…** menu at the top right and choose **Contents**. It lists the headings as a tree with guide lines, marks where you are and lets you collapse or expand heading groups like folders.

## Trash

Move a note or file to the trash from its menu in the sidebar or the **…** menu at the top right. Deleted files are in the trash can at the bottom of the sidebar, **Trash**, for **30 days**. Until then you can restore them. What you deleted last is at the top, with the day. In a long list, type a few words of the name or folder to find something. **Clear trash** deletes all of them at once, for good, together with their versions and chats.

A folder can hold files that Folio doesn't show, such as hidden ones that another program made. Folio never deletes those. When you move such a folder to the trash or rename it, it stays on the disk with these files, and Folio no longer lists it.

### Files that no note mentions

Once a day, Folio moves pictures and other files there that no note mentions. A comment, a chat and a note in the trash count as mentions too, and so does a picture that you made from another one: the original stays. What the assistant [saved from the web](../ai/research.md#save-files-and-pages) stays as long as the chat is there.

A web page, a sheet, a canvas and any [text or code file](../write/text-files.md) keep the files that they name, as long as they stay themselves. So link the main file of a paper in a note, and its chapters and figures stay too. In LaTeX the name can be without its ending, as in `\includegraphics{plot}`.

- Such a file comes back by itself when you mention it again, undo the edit that removed it, or [go back to a version](version-history.md) that shows it.
- As long as an earlier version of a note shows it, it stays in the trash, even for more than 30 days. Only **Clear trash** deletes it earlier.
- A file that you restore from the trash stays for at least 30 days, even without a mention.
