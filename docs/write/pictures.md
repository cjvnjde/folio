---
title: Pictures and videos
description: Add pictures, videos, PDFs and other files to a note in Folio, arrange galleries, and crop, turn or draw on images.
---

## Add a file

Drop it into the note, paste it, or type `/image` or `/video` to choose one. `/attach` takes any other file. Folio stores it in the folder `assets` next to the note, and writes a normal Markdown link:

```markdown
![Sunrise over the lake](assets/lake.png)
```

Pictures and videos can go anywhere: empty frames show the place while you hold them over the note. [Moving a picture](#look-closer-resize-move) works in the same way.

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

- **Zoom:** double-click a picture, or double-tap it on a phone.
- **Resize:** drag the mark at its bottom right corner, or the line that shows near a side. Double-click either to go back. On a phone, tap the picture first. The right-click menu has **Full width** and **Reset size**.
- **Move:** with a mouse, drag the picture to another place in the text, also into a callout, a list or a collapsible block. A pale copy shows where it lands, and the rest moves aside. <kbd>Escape</kbd> cancels. [Other blocks](formatting.md#move-blocks) move once you select them.
- **Ask about it:** rest the mouse on it and choose **Add to chat**, or [frame a part of it](../ai/chat.md#point-to-something).
- **More:** right-click it to copy, comment, edit or delete.

To give several pictures the same width, drag slowly: the edge holds for a moment at 25, 33, 50, 66, 75 and 100 % of the text width, and at the widths of other pictures and views in the note. Lines show the next of these widths while the edge comes closer. Drag on to let go. Every size in between is possible.

Everything that has this mark can be resized, such as a diagram, a canvas, a sheet, a PDF or a [view of your notes](properties-and-views.md#views). In a note, <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> undoes it. Sizes are the same on all your devices. They are not in the file, so other programs don't see them.

## Galleries

Pictures and videos on one line become a gallery. Add several at once, paste a picture behind an existing picture or gallery, or drag a picture over the left or right half of another one. Near the upper or lower edge, it goes above or below instead.

![A row of illustrated postcards that runs to the edge of the page](../images/gallery.webp)

Scroll sideways to see the rest. Double-click or double-tap a picture to open it, then swipe or use the arrow keys. Drag a picture to change the order, or to take it out of the gallery.

Drag the mark of one picture to make the whole gallery higher or lower. It grows until a picture is as wide as the page.

## Crop and draw on a picture

Choose the pen on a PNG, JPEG or WebP picture. It opens where it is, with a toolbar below it.

![A picture open in the note, with an arrow and a circle around a canoe, and the toolbar below it](../images/draw-on-image.webp)

- **Draw:** add lines, arrows, boxes, text or strokes of a pen or a highlighter. With **Select and move** you can change them later.
- **Colors:** the last circle is for any other color. Mix it, type its code, or choose the pipette (<kbd>I</kbd>) and press a place in the picture. Up to six colors stay there: first those that are already on the picture, then the last ones that you used.
- **Zoom:** choose **Zoom and move** (<kbd>Z</kbd>) to draw on a small part. A click makes it larger, and dragging moves the picture. The part stays while you use the other tools, and the saved picture is not affected.
- **Crop and turn:** drag the frame, choose a shape such as **1 : 1**, turn or mirror the picture, or type how many pixels wide it should be.
- **More room:** choose **Expand picture**. A small picture, one in a gallery, and any on a phone opens large at once.
- **Finish:** click outside, press <kbd>Enter</kbd> or <kbd>Escape</kbd>, or choose the check mark to keep the changes. Only the cross drops them.

These also zoom and move while you draw:

| To | Use |
| --- | --- |
| Zoom in or out | <kbd>+</kbd> or <kbd>-</kbd>, also with <kbd>Ctrl/⌘</kbd>. Pinch, or hold <kbd>Ctrl/⌘</kbd> and turn the wheel, to zoom where you point |
| Show the whole picture | <kbd>0</kbd>, also with <kbd>Ctrl/⌘</kbd> |
| Move the picture | Hold <kbd>Space</kbd> and drag, scroll, hold <kbd>Shift</kbd> to scroll sideways, use the arrow keys, or move two fingers |

<kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> undoes single steps while the picture is open, and all of them at once after that.

The original stays as it is. Folio saves a copy and shows that one. Open it again to change each mark and the crop, or choose **Back to the original**. AI can [draw for you](../ai/pictures.md) as well.

## Videos

A video shows its first picture with a play button. MP4 with H.264 plays in every browser.

## From the web

Type `/link` or `/youtube` and paste the address of a picture, a video file, or a YouTube or Vimeo page:

```markdown
![Big Buck Bunny](https://www.youtube.com/watch?v=aqz-KE-bpKQ)
```

It stays a link, so it needs a connection, and the other site can see that you open it. Attach a file instead to keep it.

## PDF

A PDF shows its pages in the note. An attached one starts as a link: put the caret in it and choose **Show preview**, or write `![Manual](assets/manual.pdf)`.

- **Read:** scroll in it. Rest the mouse on it, or tap it, for the number of the page and buttons to turn it.
- **Work with it:** double-click it, or choose **Expand PDF**, to [search it, highlight in it and ask the assistant about it](../ai/files.md).
- **Resize:** its width and its height change separately.

## Office files and e-books

A Word, Excel, PowerPoint or EPUB file is a link in the note. Click it and choose **Open** to [read it in Folio](../ai/files.md#office-files-and-e-books).

## Audio

Audio gets a player. You can also [turn it into text](voice-notes.md#use-your-own-audio-files), or [dictate](voice-notes.md). [CSV, text and code files](text-files.md) have a page of their own.
