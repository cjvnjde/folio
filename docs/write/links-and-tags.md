---
title: Links and tags
description: Connect notes in Folio with links, wiki links, backlinks and tags, link to headings, and embed one note in another.
---

## Link to a note

Type `@` and a part of the name, and press <kbd>Enter</kbd>.

![The menu with notes that opens after typing @ and two letters](../images/link-picker.webp)

This writes an ordinary Markdown link, such as `[Trail notes](Trail%20notes.md)`. If you know wiki links from Obsidian, type `[[` instead.

To make a link of words that are already there, select them and press **Link** in the toolbar. Type a part of a name there, or paste a web address, and press <kbd>Enter</kbd>. A web address that you paste over selected words does the same, and over the words of a link it changes where the link leads.

- **Preview:** rest the mouse on a link to see what is in the note.
- **Follow:** <kbd>Ctrl/⌘</kbd>-click it, or put the caret in it and press <kbd>Ctrl/⌘</kbd> <kbd>Enter</kbd>. On a phone, tap it and choose **Open**.
- **Create or restore:** follow a link to a note that doesn't exist yet, and Folio offers to create it, or to restore it if a matching note is in the [trash](../organize/files-and-search.md#trash). Such a link is gray.

![A small preview of a note over its link](../images/link-preview.webp)

When you move or rename a note, the links to it are corrected in all notes.

## Link to a source

Put the exact words that you rely on into the title of a link, in quotation marks behind the address:

```markdown
Naps help memory. [Nature](https://example.org/naps "the exact words of the page")
```

With three words or more, the link shows as a small label with an icon. Rest the mouse on it to read the words, and open it to get to them on the page. The assistant [writes its sources this way](../ai/research.md#keep-the-sources-in-a-note).

## See what links here

**Backlinks**, in the menu next to the name of the note, lists the notes that link to it.

## Link to a heading or a line

| Write | It leads to |
| --- | --- |
| `[[Launch#Next steps]]` | A heading in another note |
| `[[#Next steps]]` | A heading in this note |
| `[[Launch\|the plan]]` | The note, shown as “the plan” |
| `[Plan](Launch.md#next-steps)` | The same heading, as a Markdown link |
| `[[Launch#^rollback]]` | The line that ends in `^rollback` |
| `[Subtitles](assets/movie.srt#line=42)` | Line 42 of a text file or note (`[[Launch#line=42]]`) |

Type `#` inside the brackets to choose from the headings of a note.

If two notes have the same name, `[[Launch]]` opens the one at the top of the vault first, then the one in the same folder. If it is still not clear, Folio asks. Write the folder too, as in `[[Projects/Launch]]`, to be exact.

## Show a note in another note

Put an exclamation mark before a wiki link: `![[Launch]]` shows the whole note with its [charts](charts.md) and [views](properties-and-views.md), and `![[Launch#Next steps]]` one section. It follows the original, and you change it there. A line at its left side tells it apart from the note around it, as with [CSV, text and code files](text-files.md).

Rest the mouse on it, or tap it, for its buttons. **Open original** opens the note, where you can change it, and **Show as link** leaves only a link. To go back, put the caret in the link and choose **Show preview**.

## Tags

Type `#` and a word, such as `#trip`, anywhere in the text. Folio suggests the tags that you already use.

- **Tags in tags:** `#trip/hiking` also counts as `#trip`.
- **Find:** click a tag to see the notes that have it, and type to narrow them down.
- **All tags:** open the search and type `#`.

![All tags in the search, each with the number of its notes](../images/tags.webp)

A tag can have letters, numbers, emoji, `_` and `-`, but not only digits. Capital letters make no difference. If a tag doesn't belong in the text, put it into the [properties](properties-and-views.md): `tags: [trip, family]`.

## Copy a link for later

Right-click a note in the list and choose **Copy link** for an address such as `/n/launch-plan-k3f9x2`. It keeps working after you rename or move the note. It is for you only: whoever opens it has to sign in.
