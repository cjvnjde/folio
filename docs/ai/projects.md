---
title: Projects
description: Turn a folder into a project with a goal, rules, decisions and where things stand, so that every chat in it knows them. Projects can be inside other projects.
---

A **project** is a folder with a note named **Project**. What you write in this note, the assistant knows in every chat and comment on the notes of the folder. You don't have to explain it again.

## Make a project

Right-click a folder and choose **Make a project**. On a touchscreen, press and hold the folder. Folio adds the note and asks you for the first parts:

| Part | What to write |
| --- | --- |
| **Goal** | What you want to reach: “A thesis of 60 pages about sleep and memory, until June” |
| **How to work** | What the assistant should always know or do here: “Write in German. Cite only papers that I have in Sources” |
| **Decisions** | What is settled, so that nobody asks again |
| **Where we are** | What is done, and what comes next |

These parts are only a start. It is a normal note: change the headings, add links, or write just one sentence.

You can also ask: “Make this folder a project. I want to learn Italian until summer.” Or create a note named `Project` yourself, in any folder. Capital letters make no difference, and it can have an [icon](../write/first-note.md#give-the-note-an-icon). The folder then shows this icon in the sidebar.

To end a project, rename or delete the note. The other notes stay as they are.

## Projects inside projects

A folder in a project can be a project too. In a note, the assistant knows the project notes of **all folders around it**, from the outside in:

```text
Project.md                  for all your notes
Studies/
  Project.md                for everything in Studies
  Thesis/
    Project.md              for everything in Thesis
    Chapter 1.md            ← a chat here knows all three
```

So write what counts for everything outside, and only what is special further inside. When two of them disagree, the closer one counts. What you ask for in a message comes first.

A project note that is in no folder counts everywhere, also in [chats without a note](chat.md#chat-without-a-note). Such a chat also knows the projects of the files that you mention with `@`.

## Good to know

- **See what it used.** The list behind [**Worked for …**](chat.md#see-what-it-did) names the project notes that an answer goes by.
- **Changes count at once.** The next message has the new text. The assistant changes a project note only when you ask, for example: “Add this to the decisions.”
- **[Scheduled tasks](scheduled-tasks.md)** know the projects around the note or folder that they write to. They never change a project note, and [pause](scheduled-tasks.md#when-it-pauses) when an agent or another program did.
- **[Agents](../agents/connect.md)** that you connect know what a project note is and read it by themselves, if they may read its folder.
- **Keep it short.** Each message has all of these notes. A long one is cut after 8 KB, about 1,300 words, and the assistant opens the rest when it needs it.
- **Take care whom you let write there.** The assistant follows a project note like your own words, also when another program or an agent changed it.
- Notes named **Project** in the folders **Templates** and **Prompts** are ordinary [templates](../write/templates.md) and [prompts](saved-prompts.md).

For what counts everywhere and is not about your notes, use [instructions](memory.md#write-instructions). For facts about you, there is the [memory](memory.md).
