---
title: Read and edit files together
description: Open a PDF, a table, a canvas or a code file over your Folio note, with the chat beside it. Ask about it, highlight, and let AI change it.
---

Open a file of a note as large as the page, with the chat beside it. The assistant knows which file and which page you look at.

![A PDF over the note, with a highlighted sentence, and the chat beside it](../images/pdf-chat.webp)

## Open a file

Rest the mouse on the file in the note, or tap it, and choose **Expand PDF**. For other files, the button is **Expand canvas**, **Expand file** or **Expand page**. You can also double-click a PDF or a canvas, or follow a link to a file.

| File | What you can do in it |
| --- | --- |
| PDF | Read, zoom, search, and take quotes into the note |
| [CSV table](../write/text-files.md#tables) | Change cells, rows and columns |
| [Canvas](../write/canvases.md) | Draw |
| [Text or code](../write/text-files.md#text-and-code) | Write and search |
| [Web page](../write/interactive-html.md) | Use it with more room |

The tools for the file are at the top, next to its name. <kbd>Escape</kbd> or **Back to the note** closes it. Changes save by themselves. If the chat covers the file, choose **Open chat in right panel**.

## Ask about it

Write as if the assistant looked over your shoulder:

- “Explain this figure.”
- “What is weak in this method?”
- “Does this fit what I wrote in the note?”

To point to certain words, select them and choose **Chat**, or press <kbd>Ctrl/⌘</kbd> <kbd>J</kbd>. A reference such as `@selection:1` appears in your message. Click it to see the words in the file again.

Behind what the assistant took from a PDF is [a label](research.md#check-the-sources). Click it, and the PDF goes to the page and marks the words.

## Let AI change it

Say what you want in the open file:

- “Add a column with the difference” in a table
- “Return 0 for an empty list” in a script
- “Make this green” on a canvas, with a shape selected

The change shows right away, and <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> takes it back. A PDF can't be changed.

The note behind the file changes only when you say so: “Write the main points of this paper into the note.”

## Take quotes from a PDF

Select words in the PDF and choose **Add to note**. They go into the note as a quote, with a link to the page:

```markdown
> Practice tests slow down forgetting.
> [Smith 2021, page 4](assets/Smith%202021.pdf#page=4)
```

The words are marked in the PDF as long as the quote is in the note. So your highlights are ordinary text: write your thoughts below them, search for them, or ask the assistant to sum them up. Click the link to go back to the page. The PDF itself never changes.

> [!NOTE]
> A scanned page has no words that you can select. The assistant can still read it as a picture if your model can see.
