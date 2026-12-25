---
title: What the AI can see
description: Which parts of your notes Folio sends to an AI provider, when it does, and how to keep notes away from it.
---

**Without a provider, nothing is sent.** With one, Folio sends something only when you ask: with a chat message, a comment, a voice note, or a request for a picture or icon. A [scheduled task](scheduled-tasks.md) that you turned on sends something at each run.

## What goes to the provider

| You… | The provider gets |
| --- | --- |
| Ask in the chat | Your message, the open note, all earlier messages of this chat or a [summary](chat.md#long-chats) of them, and what the assistant looks up or looked up before in other notes |
| Write in a chat or a comment, or run a scheduled task | Also your [instructions and what Folio remembers about you](memory.md) |
| Start a [chat without a note](chat.md#chat-without-a-note) | Your message, once more by itself, to find a name for the chat. With a note open beside the chat, also its name. The assistant reads the note when it needs it |
| Select a passage first | The passage and a little text around it. The assistant can still look up more |
| Comment on text | The passage, the text around it and this conversation. The assistant can look up more |
| Comment on a picture | The picture and this conversation, not the note |
| Dictate into a note, the chat or a comment, or choose **Transcribe** | Only the sound. Not the note, and not the name of the file |
| Turn on a scheduled task | At each run: the prompt, the note that it writes to, and what the assistant looks up in other notes |
| Generate a picture or icon in a note | Only your description |
| Ask for a picture in the chat | The image model gets a description that the assistant writes, and the picture that it changes |
| Ask for an emoji | Only the words that you typed |

> [!IMPORTANT]
> The assistant can search and read **your whole vault** to answer. A mention or a selection helps it, but is no lock. Use a provider that you would trust with all your notes.

## Other places

- **Web search:** the search words go to Brave or to your SearXNG server.
- **Web pages:** your server opens them, not your browser. The page sees the address of your server, and none of your sign-ins.
- **[MCP servers](mcp-servers.md#what-the-server-sees)** that you added and mention with `@`: they get what the model writes into a call, and that can be text from your notes. The provider gets their answers. Without a mention, they get nothing. A scheduled task uses the ones that you chose for it.

## What it can't do

- It can't change anything without a message or a comment from you. You can undo what it did, in the note or with the [version history](../organize/version-history.md).
- A [scheduled task](scheduled-tasks.md#what-a-run-can-change) works by itself, but writes only to the note or folder that you named, and only after you turned it on. You can undo that too.
- It can't run programs on your server.
- It can't use an MCP server that you don't mention in the message, and asks you before a tool there may change something. A scheduled task can use only what you allowed when you turned it on.
- It can't see your password, your keys or your settings, apart from your [instructions](memory.md).

## Keep notes away from AI

There is no setting for single notes. You can:

- Turn AI off on a device in **Settings → AI**.
- Not set up a provider, and use only [comments and notes](../write/first-note.md) without answers.
- Run a [model of your own](set-up.md#1-get-a-key), so that nothing leaves your machines.
- Keep your voice on your server: uncheck **Voice** for the model in **Settings → AI → Manage models**. You can still record into a note, without the text.
- Give an outside [agent](../agents/connect.md#permissions) only one folder.

How long a provider keeps your data is up to its terms. Read them before you send something private.
