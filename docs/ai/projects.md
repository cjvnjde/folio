---
title: Projects
description: Turn a folder in Folio into a project, write its rules once, and start chats right in the folder.
---

A **project** is a folder with a note named **Project**. What you write in this note, the assistant knows in every chat in the folder, and in every chat and comment on its notes. You explain your work only once.

![A project note with a few sentences about a thesis. In the file tree, its folder is marked](../images/project.webp)

Use one for work with many notes and chats: a thesis, a trip, a language that you learn.

## Make a project

Right-click a folder and choose **Make a project**. On a touchscreen, press and hold it. Folio adds an empty note. Write in your own words what the assistant should always know there:

> A thesis of 60 pages about sleep and memory, until June. Write in German, and cite only papers that I have in Sources.

There is no form to follow. One sentence is enough, and it can be about anything: what you want to reach, how to work, what is settled, or what comes next. Type `@` to name an [MCP server](mcp-servers.md) that the assistant should use there, as in “Open tasks are in @Tracker”. It is a normal note, and its [icon](../write/first-note.md#give-the-note-an-icon) shows at the folder.

You can also ask: “Make this folder a project. I want to learn Italian until summer.” Or create a note named `Project` yourself.

## Open the project note

The note is [hidden](../organize/files-and-search.md#hide-files-and-folders) in the file tree, so that it doesn't stand between your other notes. You open it from its folder:

- Point at the folder and click the small notebook.
- Or right-click the folder and choose **Open project note**. On a touchscreen, press and hold it.

While the note is open, its folder is marked. The search finds it like any other note.

Rest the mouse on the folder to see what it is for: Folio shows the first sentence of the note. To show something else there, give the note the property [description](../write/properties-and-views.md#say-what-a-note-or-folder-is-for).

To end a project, choose **Remove project note** in the same menu. The note goes to the [trash](../organize/files-and-search.md#trash), and the others stay as they are.

## Chat in a folder

Right-click a folder and choose **New chat**. On a touchscreen, press and hold it. The chat belongs to that folder, fills the page, and names itself after your first message.

- **Knows the folder:** the assistant gets all project notes of this folder and the folders around it, and a list of the files inside with their [descriptions](../write/properties-and-views.md#say-what-a-note-or-folder-is-for). Both go along once, and again only when something changes.
- **Saves there:** new notes, downloaded pages and attachments go into this folder by default.
- **Folder menu:** click the folder name in the top bar to open its project notes beside the chat, choose **Make a project** if it has none yet, or **Reveal in tree**. Click the chat title beside it to switch between the chats of this folder or start a new one.
- **Open notes beside it:** click a link to a note in an answer to [work on notes beside the chat](chat.md#work-on-several-notes-from-one-chat). The folder's project notes stay active while you move between notes.

Chats in a folder stay with it when you rename or move the folder, and appear in **Chats** under the filter **In folders**.

## Keep it up to date

A change counts from the next message on. The assistant changes a project note only when you ask, for example: “Add this to the project note”, or “Write down there what is done”.

A chat gets the note once, and again only after you change it. So a long chat costs no more because of it. Still, keep it short: what is longer than 8 KB, about 1,300 words, the assistant opens only when it needs it.

## Projects inside projects

A folder in a project can be a project too. In a note, the assistant knows the project notes of **all folders around it**:

```text
Project.md                  for all your notes
Studies/
  Project.md                for everything in Studies
  Thesis/
    Project.md              for everything in Thesis
    Chapter 1.md            ← a chat here knows all three
```

Write what counts for everything outside, and only what is special further inside. When two of them disagree, the closer one counts. What you ask for in a message comes first, and a project counts more than your [instructions in the settings](memory.md#write-instructions).

A project note that is in no folder has its own line in the file tree. It counts everywhere, also in [chats without a note](chat.md#chat-without-a-note). Such a chat also knows the projects of the files that you mention with `@`. A folder that you mention brings its projects into every chat.

## Instructions for one note

What counts for a single note goes into the note itself: [add a property](../write/properties-and-views.md#instructions-for-a-note) with the name `instructions`.

> Keep the table sorted by date. Write the distance in kilometres.

With `@`, it can name an [MCP server](mcp-servers.md) too. The assistant follows it in every chat and comment on this note, also when the note is long. If it says something else than a project, the note counts. A change counts from the next message on, and the assistant changes the instructions only when you ask.

In other notes that the assistant reads on the way, `instructions` are only text. What is longer than 8 KB it opens only when it needs it.

## Good to know

- **See what it used:** the list behind [**Worked for …**](chat.md#see-what-it-did) names the project notes and the instructions of the note that an answer goes by.
- **[Scheduled tasks](scheduled-tasks.md)** know the projects around the note or folder that they write to. If they write to one note, they follow its instructions too. They never change either, and [pause](scheduled-tasks.md#when-it-pauses) when an agent or another program did.
- **[Agents](../agents/connect.md)** that you connect are told to read project notes and the instructions of a note, if they may read them.
- **Be careful who can write there.** The assistant follows a project note and the instructions of a note like your own words, also when another program changed them.
- A note named **Project** in the folder **Templates**, **Skills** or **Automations** is an ordinary [template](../write/templates.md), [skill](skills.md) or [automation](scheduled-tasks.md).

What counts everywhere and is not about your notes belongs in the [instructions](memory.md#write-instructions).
