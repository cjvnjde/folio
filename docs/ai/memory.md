---
title: Instructions and memory
description: Tell the assistant how it should always work, and see, change or delete what Folio remembers about you from your chats.
---

You can tell the assistant about yourself once, and it knows that in every chat. What counts only for the notes in one folder belongs in a [project](projects.md).

| | What it is for | Who writes it |
| --- | --- | --- |
| **Instructions** | How it should always answer and work | You |
| **Memory** | Facts about you: people, places, taste, habits, how you do things | The assistant, and you |

## Write instructions

Open **Settings → AI** and write into **Instructions**, for example:

> Answer in short sentences. Use metric units. In lists of films, always add the year.

They can have up to 4,000 characters, save by themselves, and count for chats, comments and [scheduled tasks](scheduled-tasks.md). What you ask for in a message comes first, and so do a [project](projects.md) and the instructions of a note.

## What it remembers

When you mention something that will matter in many later chats, such as your job, the assistant can keep it. A quiet line under its answer says so: “Remembered: Sister Kim only watches documentaries”. Change or forget it right there with the icons. **Undo** brings back what you forgot by mistake.

You can also ask for it: “Remember that I'm vegetarian”, or “Forget that I have a dog”.

- It keeps only what **you** say in a chat, not what is in a note, a project, a file or a web page.
- It keeps passwords, health, money and similar things only if you ask for exactly that.
- It leaves out plans, dates and what matters only to one chat or note. If it isn't sure, it keeps nothing. To be sure, say “remember this”, or write it down yourself.
- When something changes, it corrects the line instead of adding another one.

## Longer things

Some things need more than a line: how you want meeting minutes written, your packing list, the style of your blog. Such a memory has two parts:

- **A short line** that says what it is about, such as “How I want minutes written”. The assistant knows it in every chat.
- **Details** below it, as long as you need. The assistant opens them only when they fit what you ask for.

[The list of what the assistant did](chat.md#see-what-it-did) shows **Read memory** when it opened one.

## See and change it

Open **Settings → AI → Memory**.

![The memory in the settings: a switch, a field to add something, and five facts with a bin beside each. One has details below its line](../images/memory.webp)

| You want to… | Do this |
| --- | --- |
| Change one | Click it. <kbd>Enter</kbd> or a click elsewhere saves it, <kbd>Shift</kbd> <kbd>Enter</kbd> starts a new line. <kbd>Esc</kbd> leaves it as it was |
| Forget one | Click the bin beside it. **Undo** brings it back |
| Add one yourself | Write into **Add something to remember** and press <kbd>Enter</kbd>. The field for **Details** appears below, and <kbd>Shift</kbd> <kbd>Enter</kbd> goes there |
| Stop it from learning | Turn off **Remember things from chats** |

With the switch off, nothing new is saved. The assistant still uses the lines in the list. Delete them if it should not.

## Where it is

Instructions and memory are on your server, in Folio's database. They are not in your notes, not in Git and not visible to [agents](../agents/connect.md) that you connect. A [backup](../maintain/back-up.md) has them.

All lines [go to your AI provider](privacy.md#what-goes-to-the-provider) once in each chat, and details when the assistant opens them. Folio keeps up to 200 lines with 300 characters each, and up to 4,000 characters of details for each line.
