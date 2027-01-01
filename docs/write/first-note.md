---
title: Your first note
description: Create, write and find your first note in Folio, and learn how the workspace is laid out.
---

![A note next to the folder tree, with the search and the switch between Files and Chats at the top left](../images/workspace.webp)

On the left are your files, with **Search** above them. If you use an AI, **Chats** shows your [chats](../ai/chat.md#find-a-chat-again) in their place. The note is in the middle. The menu next to its name has its versions, backlinks, exports and **Move to trash**. To rename, copy or hide it, right-click it in the list.

## Write a note

1. Choose the **+** above your files. For a note in a folder, use the **+** beside the folder instead.
2. Type a title, such as `Weekend in Porto`, and press <kbd>Enter</kbd>. The file gets the same name: `Weekend in Porto.md`.
3. Type `/` and a few letters, such as `/todo`, and press <kbd>Enter</kbd>. Then write your first task and click its box.

![The menu that opens when you type a slash, with text types and headings](../images/slash-menu.webp)

There is no save button. Folio saves while you type. If you go offline or sync runs into trouble, a status bar appears at the bottom of the sidebar. You can also check the status at any time in **Settings → Device**:

| Status | Meaning |
| --- | --- |
| **Saved on device** | The change is in this browser, and waits to be sent |
| **Offline · 3 pending** | There is no connection. Three changes wait in this browser |
| **Synced** | The server has everything |

## Two views of the same text

In **Live Preview**, you write in the finished page. Press <kbd>Ctrl/⌘</kbd> <kbd>E</kbd>, or choose **Source** in the menu next to the name of the note, to see the Markdown in the file. The button at the top right leads back.

![The same note as Markdown source with line numbers](../images/source.webp)

Both change the same text, so use the one that you like. Switching never rewrites your file.

## Give the note an icon

Rest the mouse above the title and choose **Add icon**. You can search for an emoji by its name or an idea, such as *budget* or *deadline*, or upload a picture. With AI, **Suggest emoji** finds one that fits, and **Paint** makes a picture of what you typed.

Emoji appear once in your default skin tone from **Settings → Appearance**. Right-click an emoji, or press and hold it on a touchscreen, to pick another tone for that one choice. Emoji you picked recently stay at the top under **Recent**.

The pictures that you upload or have painted stay above the emoji, under **Yours**, so that you can give them to other notes too. To cut out a part of one, turn it or mirror it, rest the mouse on it and choose the pencil. On a touchscreen, press and hold it. The one before stays as well. The trash can in there deletes it, unless a note still has it.

You can also ask the [assistant](../ai/chat.md): “Give this note a beach emoji”, or “Make an icon of a sailing boat for it”.

The icon stands beside the note in the list of files, and in the tab of your browser.

## Where your note is

In a folder on the server, as an ordinary text file, with its pictures in `assets` next to it:

```text
Trips/
  Weekend in Porto.md
  assets/
    river.jpg
```

Comments, chats and older versions are kept outside of the file, so the text stays clean.

## Next

- [Text and formatting](formatting.md)
- [Links and tags](links-and-tags.md)
- [Files and search](../organize/files-and-search.md)
