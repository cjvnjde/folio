---
title: Instructions and memory
description: Tell the assistant how it should always work, and see, change or delete what Folio remembers about you from your chats.
---

You can tell the assistant about yourself once, and it knows that in every chat.

| | What it is for | Who writes it |
| --- | --- | --- |
| **Instructions** | How it should always answer and work | You |
| **Memory** | Short facts about you: people, places, taste, habits | The assistant, and you |

## Write instructions

Open **Settings → AI** and write into **Instructions**, for example:

> Answer in short sentences. Use metric units. In lists of films, always add the year.

They save by themselves, and count for chats, comments and [scheduled tasks](scheduled-tasks.md). What you ask for in a message comes first.

## What it remembers

When you mention something in a chat that will still be true later, the assistant can keep it. A quiet line under its answer says so: “Remembered: Sister Kim only watches documentaries”. Change or forget it right there with the icons.

You can also ask for it: “Remember that I'm vegetarian”, or “Forget that I have a dog”.

- It keeps only what **you** say in a chat, not what is in a note, a file or a web page.
- It keeps passwords, health, money and similar things only if you ask for exactly that.
- It doesn't catch everything. If something matters, say “remember this”, or write it down yourself.

## See and change it

Open **Settings → Memory**.

![The memory in the settings: a switch, a field to add something, and five short facts with a bin beside each](../images/memory.webp)

| You want to… | Do this |
| --- | --- |
| Change a line | Click it. <kbd>Enter</kbd> saves, <kbd>Esc</kbd> leaves it as it was |
| Forget a line | Click the bin beside it |
| Add one yourself | Write it into **Add something to remember** |
| Stop it from learning | Turn off **Remember things from chats** |

With the switch off, nothing new is saved. The assistant still uses the lines in the list. Delete them if it should not.

## Where it is

Instructions and memory are on your server, in Folio's database. They are not in your notes, not in Git and not visible to [agents](../agents/connect.md) that you connect. A [backup](../maintain/back-up.md) has them.

All lines [go to your AI provider](privacy.md#what-goes-to-the-provider) with each message. Folio keeps up to 200 of them, with 300 characters each.
