---
title: Pictures and videos
description: Add pictures, videos, PDFs and other files to a note in Folio, arrange galleries, and draw on images.
---

## Add a file

Drop it into the note, paste it, or type `/image` or `/video` to choose one. `/attach` takes any other file. Folio stores it in the folder `assets` next to the note, and writes a normal Markdown link:

```markdown
![Sunrise over the lake](assets/lake.png)
```

A file can have up to 64 MiB. The [server setting](../reference/settings.md#files) `UPLOAD_LIMIT_MIB` changes that.

> [!IMPORTANT]
> Files that no note mentions go [to the trash](../organize/files-and-search.md#files-that-no-note-mentions) once a day. Keep a link to a file that you want to keep.

## Put it where you like

A picture that you add gets a line of its own. That is only where it starts: in [**Source**](formatting.md#write-markdown-yourself) you can put it anywhere.

- **Within a line:** write text before or after it. A small picture then sits between the words.
- **Moved in:** put up to three spaces in front of it, for example to show that it belongs to the paragraph above. Four spaces after an empty line make code in Markdown.
- **In another block:** list items, quotes, callouts and collapsible blocks can hold pictures and galleries, also those that you add with `/`.

```markdown
- [ ] Choose a photo for the cover
  ![Sunrise over the lake](assets/lake.png)
```

In Live Preview, click beside a picture to write before or after it. Next to a picture in a list, that text becomes part of the item. `/` opens the menu there as well.

## Look closer, resize, move

- **Zoom:** double-click a picture.
- **Resize:** drag the mark at its bottom right corner, or the line that shows near a side. Double-click either to go back. On a phone, tap the picture first. The right-click menu has **Full width** and **Reset size**.
- **Move:** drag the picture to another place in the text, also into a callout, a list or a collapsible block. [Other blocks](formatting.md#move-blocks) move once you select them.
- **More:** right-click it to copy, comment, draw or delete.

To give several pictures the same width, drag slowly: the edge holds for a moment at 25, 33, 50, 66, 75 and 100 % of the text width, and at the widths of other pictures in the note. A line shows while it holds. Drag on to let go. Every size in between is possible.

Everything that has this mark can be resized, such as a diagram, a canvas or a PDF. In a note, <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> undoes it. Sizes are saved in this browser, not in the file. Its other tabs show a new size at once.

## Galleries

Pictures and videos on one line become a gallery. Add several at once, or drag a picture to the side of another one.

![A row of illustrated postcards that runs to the edge of the page](../images/gallery.webp)

Scroll sideways to see the rest. Double-click a picture to open it, then swipe or use the arrow keys.

Drag the mark of one picture to make the whole gallery higher or lower. It grows until a picture is as wide as the page.

## Draw on a picture

Choose the pen on a PNG, JPEG or WebP picture. Add arrows, boxes, text or lines, and choose **Save**.

![A picture open for drawing, with an arrow and a circle around a canoe](../images/draw-on-image.webp)

The original stays as it is. Folio saves a copy and shows that one. Open it again to change or remove each mark, or to compare it with the original. AI can [draw for you](../ai/pictures.md) as well.

## Videos

A video shows its first picture with a play button. MP4 with H.264 plays in every browser.

## From the web

Type `/link` or `/youtube` and paste the address of a picture, a video file, or a YouTube or Vimeo page:

```markdown
![Big Buck Bunny](https://www.youtube.com/watch?v=aqz-KE-bpKQ)
```

It stays a link, so it needs a connection, and the other site can see that you open it. Attach a file instead to keep it.

## PDF and audio

A PDF shows its pages in the note. An attached one starts as a link: put the caret in it and choose **Show preview**, or write `![Manual](assets/manual.pdf)`.

- **Read:** scroll in it. Rest the mouse on it, or tap it, for the number of the page and buttons to turn it.
- **Work with it:** double-click it, or choose **Expand PDF**, to [search it, take quotes from it and ask the assistant about it](../ai/files.md).
- **Resize:** its width and its height change separately.

Audio gets a player. You can also [turn it into text](voice-notes.md#use-your-own-audio-files), or [dictate](voice-notes.md). [CSV, text and code files](text-files.md) have a page of their own.
