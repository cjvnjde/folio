---
title: Read and edit files together
description: Open a PDF, an Office file, an e-book, a table, a sheet, a canvas or a code file over your Folio note or on its own page, with the chat beside it. Ask about it, highlight, let AI change it, and work with what is in a ZIP file.
---

Open a file as large as the page, with the chat beside it. The assistant knows which file and which page you look at.

![A PDF over the note, with a highlighted sentence, and the chat beside it](../images/pdf-chat.webp)

## Open a file

Rest the mouse on the file in the note, or tap it, and choose **Expand PDF**. For other files, the button is **Expand table**, **Expand sheet**, **Expand canvas**, **Expand file** or **Expand page**. You can also double-click a PDF, a sheet or a canvas, or follow a link to a file.

Without its note, a file opens on **a page of its own**: click a link to it in a [chat beside your notes](chat.md#work-on-several-notes-from-one-chat), or choose it in the sidebar, where [Show hidden](../organize/files-and-search.md#hide-files-and-folders) brings the attachments. The chat stays beside it if you came from one. All of this page works there too, except [highlights](#highlight-in-a-pdf), which need a note to go into.

| File | What you can do in it |
| --- | --- |
| PDF | Read, zoom, search, and highlight |
| [Word, Excel, PowerPoint or e-book](#office-files-and-e-books) | Read and search |
| [CSV table](../write/text-files.md#tables) | Change cells, rows and columns |
| [Sheet](../write/sheets.md) | Calculate, format, add rows and tabs, and search |
| [Canvas](../write/canvases.md) | Draw |
| [Text or code](../write/text-files.md#text-and-code) | Write and search |
| [Web page](../write/interactive-html.md) | Use it with more room |

The tools for the file are at the top, next to its name. <kbd>Escape</kbd> or **Back to the note** closes a file that is over a note. Changes save by themselves. If the chat covers the file, choose **Open chat in right panel**.

## Ask about it

Write as if the assistant looked over your shoulder:

- “Explain this figure.”
- “What is weak in this method?”
- “Does this fit what I wrote in the note?”

Behind what the assistant took from a PDF is [a label](research.md#check-the-sources). Click it, and the PDF goes to the page and marks the words.

## Point to something in it

A [label and a preview](chat.md#point-to-something) appear in your message, and the place in the file gets the same number.

| In | Do this |
| --- | --- |
| A PDF, a text file, a Word file, slides or an e-book | Select words and choose **Chat** |
| A PDF, for a figure, a formula or a scan | Choose **Frame an area** at the top, and drag a frame around it |
| A CSV table or an Excel file | Click a cell and choose **Add to chat** at the top |
| A sheet | Select cells and choose **Add to chat** at the top |
| A canvas | Select shapes and choose **Add to chat** at the top |

Then ask: “What could be the reason for this?” The assistant gets the text of the whole file with it, up to about 25 pages, and searches in longer ones. With a frame, it sees the detail and the whole page.

What you have not sent yet is blue on the page. The places of your last message only have a thin line.

## Let AI change it

Say what you want in the open file:

- “Add a column with the difference” in a table
- “Show these in euros” in a sheet, with some cells selected
- “Return 0 for an empty list” in a script
- “Make this green” on a canvas, with a shape selected

The change shows right away, and <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> takes it back. PDFs, Office files and e-books can't be changed.

The note behind the file changes only when you say so: “Write the main points of this paper into the note.”

## Office files and e-books

Each kind of file opens in its own form, on any device and without another program:

| File | How it shows |
| --- | --- |
| Word (`.docx`) | As one text, like a note. **Contents** at the top lists its headings |
| Excel (`.xlsx`) | As a table with the numbers of its rows, and percentages and leading zeros as in Excel. Choose another sheet below it |
| PowerPoint (`.pptx`) | One slide at a time, with all of them at the left and the speaker notes below. On a phone, they are below each other |
| E-book (`.epub`) | One chapter at a time, with all of them at the left |

- **Turn the page:** <kbd>↑</kbd> and <kbd>↓</kbd> go to the next slide, <kbd>←</kbd> and <kbd>→</kbd> to the next chapter.
- **Search in it:** press <kbd>Ctrl/⌘</kbd> <kbd>F</kbd>. The [search in all files](../organize/files-and-search.md#search) opens a file where it found the words.
- **Go on later:** the file opens where you stopped.

Folio shows the text, tables and pictures of the file. Its own fonts, colors and exact layout are missing, and so are charts, animations, and pictures in a spreadsheet. To see these, or to change the file, choose **Download**, at the top or in the menu next to its name. The file needs a connection to open.

The assistant reads more than you see here, such as comments and the formulas of a spreadsheet, and [checks the words](research.md#check-the-sources) that it quotes. It can also read Jupyter notebooks (`.ipynb`) and lists of references (`.bib`, `.ris`).

## Work with a ZIP file

Drop a ZIP into the chat or into a note, and say what you want from it:

- “What is in this ZIP?”
- “Compare the tables in the ZIP with what I wrote here.”
- “Take the pictures of the harbor out, and put them into this note.”
- “This is an export from another app. Make notes in Travel from the pages about Portugal, with their pictures.”

The assistant looks into the ZIP and reads what it needs: text, tables, PDFs and pictures. The ZIP stays as it is, and only what the assistant opens goes to your AI provider.

What you want to keep, it copies out: a page becomes a note, and other files go to your attachments. It chooses the names and places, so say how you want to have them. Then it corrects the links between the files. For an archive with hundreds of pages, go folder by folder, and look at the result before you go on.

You can't open the files in a ZIP yourself, and a note can only show those that were copied out. See also the [limits](../reference/limits.md#ai).

## Highlight in a PDF

Open the PDF from a note, select words in it and choose **Highlight**. They turn yellow, and go into the note as a quote with a link to the page:

```markdown
> Practice tests slow down forgetting.
> [Smith 2021, page 4](assets/Smith%202021.pdf#page=4)
```

The words stay yellow as long as the quote is in the note. So your highlights are ordinary text: write your thoughts below them, search for them, or ask the assistant to sum them up. Click the link to go back to the page. The PDF itself never changes.

Click yellow words to choose **Show in note** or **Chat**, or to remove the quote again. If you wrote something into the quote, change it in the note instead.

> [!NOTE]
> A scanned page has no words that you can select. Frame a part of it instead. The assistant reads it as a picture if your model can see.
