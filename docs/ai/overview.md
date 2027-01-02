---
title: What the assistant can do
description: What you can ask the AI assistant in Folio for, where you talk to it, and which page has the details.
---

With AI turned on, Folio has an assistant that can read, write and organize your notes, search the web and work with your files. You need [a provider](set-up.md) with your own key.

## Where you talk to it

| Place | Good for |
| --- | --- |
| [The chat of a note](chat.md) | Questions and changes, in this note and all others |
| [A chat in a folder](projects.md#chat-in-a-folder) | Work across a project or folder, with its project notes and file list |
| [A chat without a note](chat.md#chat-without-a-note) | Research, and what belongs to no note |
| [A chat beside your notes](chat.md#work-on-several-notes-from-one-chat) | Several notes one after the other, from one chat |
| [A file over the note](files.md) | PDFs, Office files, e-books, tables, sheets, canvases and code: ask about what you see, and change what can be changed |
| [A comment](comments.md) | One passage, table, diagram or picture |
| [An automation](scheduled-tasks.md) | Work that comes back every day, week or month |

You can type or [dictate](../write/voice-notes.md#dictate-into-the-chat-or-a-comment).

In the text of a note, a small model can also [suggest the next words](../write/suggested-words.md) while you write.

## Things to try

| Goal | Say |
| --- | --- |
| Understand | “Which open questions are left in this note?” |
| [See it](chat.md#what-an-answer-can-show) | “Explain compound interest with a formula and a chart.” |
| Rewrite | “Make this shorter and keep the links.” |
| Search your notes | “What did I write about the cabin last winter?” |
| [Open and control Folio](#open-notes-and-control-the-app) | “Open my pancake recipe”, “Switch to dark mode”, or “Export this note as PDF.” |
| Organize | “Move the meeting notes to Archive, and tag them.” |
| [Research](research.md) | “Compare the most cited papers on sleep and memory in a table.” |
| [Save from the web](research.md#save-files-and-pages) | “Download the English subtitles of this film.” |
| [Work with a video](research.md#work-with-youtube-videos) | “What does this talk say about sleep? https://youtu.be/…” |
| [Check](research.md#check-the-sources) | “Check every claim in this note against its sources.” |
| [Read a PDF or document](files.md) | “Summarize the key findings in this Word draft” or “Explain this figure.” |
| [Use a ZIP file](files.md#work-with-a-zip-file) | “Take the pictures out of this ZIP, and put them into the note.” |
| [Point to something](chat.md#point-to-something) | “Does this passage fit this picture?” |
| Edit a [file](../write/text-files.md) | “Add a column with the walking time to trails.csv.” |
| Analyze data ([Python sandbox](../install/docker.md#python-sandbox-for-data-analysis)) | “Run a paired t-test on experiment.csv and plot the comparison.” |
| Calculate | “Make a [sheet](../write/sheets.md) for the costs of our trip, with a sum for each person.” |
| Draw | “Draw our weekend in Porto on a [canvas](../write/canvases.md).” |
| [Make a picture](pictures.md) | “Make a watercolor of a fox in the snow.” |
| Build a [small tool](../write/interactive-html.md) | “Add a slider that shows my walking time for 6 km.” |
| [Choose first](chat.md#when-it-asks-you) | “Suggest three titles for this note, and let me choose.” |
| Use [another service](mcp-servers.md) | “Which issues are open in the tracker?” |
| Repeat | “Every Friday at 17:00, sum up my week in Journal.” |
| Learn Folio | “How do I record a voice note?” |

The last one works because the assistant can read these docs, for the version of Folio that you run.

## Open notes and control the app

Ask the assistant to open things or adjust Folio directly:

- **Open and jump:** “Open the note with my pancake recipe”, “Jump to the Toppings heading”, “Open lease.pdf on page 4”, “Reveal the Trips folder”, or “Open our slow films chat.” From a right-panel or full-page chat, another note opens beside the chat so you can keep talking about it.
- **Dialogs and panels:** “Open AI model settings”, “Open the trash”, “Show my skills”, “Search for #recipes”, “Show backlinks”, or “Open version history.”
- **Layout and preferences:** “Switch to dark mode”, “Make the font 18 px and widen the page”, “Switch to source mode and hide the sidebar”, or “Turn off spell check.”
- **Find and export:** “Find ‘sugar’ in this note” or “Export this note as PDF.”

App controls run only while you are viewing that chat or note.

## Explain things only once

| What should it know? | Where to write it |
| --- | --- |
| What a larger piece of work is about, and how to do it | A [project](projects.md) |
| How it should always answer | [Instructions](memory.md#write-instructions) |
| Facts about you | [Memory](memory.md) |
| A workflow or procedure to reuse on demand | A [skill](skills.md) |

## Stay in control

- You can [undo](chat.md#undo) what it changed in your notes, and [see each step](chat.md#see-what-it-did) that it took.
- It can search **all your notes**. [What the AI can see](privacy.md) lists what goes to your provider.
- You see [what each answer costs](set-up.md#see-what-an-answer-costs).
