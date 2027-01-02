---
title: Research and sources
description: Let the assistant in Folio search the web and scientific papers, compare what it finds, and show the exact words behind each claim.
---

Ask a question that needs more than your own notes. The assistant searches, reads whole pages and papers, and answers with its sources.

![An answer with a table that compares three papers. A card shows the exact words behind one of the claims](../images/research.webp)

For research that belongs to no note, use a [chat of its own](chat.md#chat-without-a-note). For longer work, such as a thesis, make its folder a [project](projects.md).

## Search the web

Give the assistant a link, or let it search once [web search is set up](set-up.md#add-web-search). It opens pages, pictures and PDFs, and follows links. It can't read pages that need a sign-in, or that show their text only with JavaScript.

## Save files and pages

Ask for it, and the assistant saves a file from the web in your vault: a picture, a sound, a PDF, or a text file such as subtitles or a table.

- “Download the English subtitles of this film, and show me every place where somebody ‘pulls strings’.”
- “Save this article as a note.”

The answer links to it. Files go to your other attachments, and a web page becomes a note with its text and its address. To have it elsewhere, say where.

The assistant can search a file as often as it needs. Only the lines that it finds go to your AI provider, not the whole file. This works in notes, text files, PDFs and web pages, and a page that it opened stays at hand for the rest of the chat. For a page that changes often, say “Load it again”.

It can't save videos, programs and archives such as ZIP files, or what needs a sign-in. If you download a ZIP yourself, it can [work with that](files.md#work-with-a-zip-file).

## Work with YouTube videos

Give the assistant the link to a video. It reads the captions, with their times, so a link in the answer can open the video at the right moment:

- “What are the main points of this talk, with their times?”
- “Find every phrasal verb in this video, and explain it in its sentence.”
- “Save the captions as subtitles in Films.”

A video becomes a note with its captions, or a file such as `Talk.srt` if you ask for subtitles. The assistant takes the language that is spoken in the video. For another one, name it.

Many captions are written by a machine, so names and rare words can be wrong. The assistant can't watch the video or listen to it: without captions, it only knows the title and the description.

> [!NOTE]
> YouTube has no official way to read the captions of other people's videos. Folio asks like the app of YouTube does. When YouTube changes something, this can stop working until Folio is updated. YouTube also refuses some servers, above all those in data centers.

## Work with papers

- “Find the most cited papers on sleep and memory since 2020, and compare their methods in a table.”
- “Who has tested the claim in Smith 2021.pdf since then?”
- “Check every claim in this note against its sources.”

The assistant searches [an open index of all fields](set-up.md#search-for-papers) and follows citations in both directions: what a paper builds on, and who cites it. It reads free copies as a whole. If your model sees pictures, it also looks at figures, tables and scanned pages.

It can't get behind a paywall. If you have such a paper, add the PDF to a note and [read it together](files.md).

## Follow the work

For work with several stages, the assistant makes **a plan** and shows which steps are done. Independent reads across your notes, attachments, web pages and read-only services run in parallel. When there is much to read, the assistant sends out up to eight **helpers** at once — each with a task of its own, optional structured fields for consistent comparison tables, and automatic step-up to a capable model when inspecting figures or charts. Key findings stay pinned in working memory during long runs without cluttering your notes.

![The list of what the assistant did: a finished plan, three helpers that each read a paper, and the cost of each model](../images/research-steps.webp)

Click the line above the answer to see all of it, also while it works. You can [close Folio](chat.md#close-folio-while-it-works) meanwhile. A [strong and a cheap model](set-up.md#use-a-strong-and-a-cheap-model) make large research better and cheaper.

## Check the sources

Behind each claim is a small label with the name of its source. Rest the mouse on it to read **the exact words** that the claim relies on. On a phone, tap it. Click it to open the source: a PDF opens at the right page, with the words marked.

Folio looks for these words in the source itself, so you don't have to trust the model:

| The card says | It means |
| --- | --- |
| Nothing more | The words are there |
| “The words are there, but they may not support this claim.” | When a [Decisions model](set-up.md#3-choose-models) is set, the quote was found verbatim but may not support the surrounding claim. The label has a dotted amber line |
| “These words are not there” | The model quoted wrongly, or the page has changed. The label has a dashed red line |
| “Folio could not read the page” | The site refuses, wants you to sign in, or the page is a scan |

Folio checks this only in chats and in notes. The labels in a [comment](comments.md) show the words too, but nobody has looked for them.

> [!IMPORTANT]
> Folio verifies that quoted words exist in the source (and checks claim support when a Decisions model is configured), but important conclusions are still for you to judge.

## Keep the sources in a note

When the assistant writes into a note what it took from a source, the labels stay with the text. You can check it months later, without the chat.

![A note about what others found, with labels behind the claims, and the words of one source in a card](../images/source-in-note.webp)

- **Read the words:** rest the mouse on a label, or put the caret in it. On a phone, tap it.
- **Open the source:** <kbd>Ctrl/⌘</kbd>-click the label, or press **Open** when the caret is in it.
- **Change or remove it:** a label is [a link with the words in its title](../write/links-and-tags.md#link-to-a-source). Edit it like any other link.

Folio looks for the words before it saves the note. If they are not in the source, or Folio can't read it, only a plain link stays. When the assistant writes a reference that it saw nowhere, it has to look the paper up again.

If you don't want labels, ask for a text without sources.
