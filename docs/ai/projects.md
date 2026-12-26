---
title: Projects
description: Turn a folder in Folio into a project with a goal, rules and decisions, so that the assistant knows them in every chat about its notes.
---

A **project** is a folder with a note named **Project**. What you write in this note, the assistant knows in every chat and comment on the notes of the folder. You explain your work only once.

![A project note with the goal, how to work, the decisions and where things stand, next to the chapters of a thesis](../images/project.webp)

Use one for work with many notes and chats: a thesis, a trip, a language that you learn.

## Make a project

Right-click a folder and choose **Make a project**. On a touchscreen, press and hold it. Folio adds the note with these parts:

| Part | What to write |
| --- | --- |
| **Goal** | What you want to reach: “A thesis of 60 pages about sleep and memory, until June” |
| **How to work** | What the assistant should always know or do here: “Write in German. Cite only papers that I have in Sources” |
| **Decisions** | What is settled, so that nobody asks again |
| **Where we are** | What is done, and what comes next |

It is a normal note, so change the parts as you like, or write just one sentence. Its [icon](../write/first-note.md#give-the-note-an-icon) shows at the folder.

You can also ask: “Make this folder a project. I want to learn Italian until summer.” Or create a note named `Project` yourself.

To end a project, rename or delete this note. The others stay as they are.

## Keep it up to date

A change counts from the next message on. The assistant changes a project note only when you ask, for example: “Add this to the decisions”, or “Write down where we are”.

Keep it short, because each message has the whole note. What is longer than 8 KB, about 1,300 words, the assistant opens only when it needs it.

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

Write what counts for everything outside, and only what is special further inside. When two of them disagree, the closer one counts. What you ask for in a message comes first.

A project note that is in no folder counts everywhere, also in [chats without a note](chat.md#chat-without-a-note). Such a chat also knows the projects of the files that you mention with `@`.

## Good to know

- **See what it used:** the list behind [**Worked for …**](chat.md#see-what-it-did) names the project notes that an answer goes by.
- **[Scheduled tasks](scheduled-tasks.md)** know the projects around the note or folder that they write to. They never change a project note, and [pause](scheduled-tasks.md#when-it-pauses) when an agent or another program did.
- **[Agents](../agents/connect.md)** that you connect read project notes by themselves, if they may read the folder.
- **Be careful who can write there.** The assistant follows a project note like your own words, also when another program changed it.
- A note named **Project** in the folder **Templates** or **Prompts** is an ordinary [template](../write/templates.md) or [prompt](saved-prompts.md).

What counts everywhere and is not about your notes belongs in the [instructions](memory.md#write-instructions).
