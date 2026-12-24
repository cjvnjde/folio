---
title: What the AI can see
description: Which parts of your notes Folio sends to an AI provider, when it does, and how to keep notes away from it.
---

**Without a provider, nothing is sent.** With one, Folio sends something only when you ask: with a chat message, a comment, a voice note, or a request for a picture or icon.

## What goes to the provider

| You… | The provider gets |
| --- | --- |
| Ask in the chat | Your message, the open note, all earlier messages of this chat or a [summary](chat.md#long-chats) of them, and what the assistant looks up or looked up before in other notes |
| Select a passage first | The passage and a little text around it. The assistant can still look up more |
| Comment on text | The passage, the text around it and this conversation. The assistant can look up more |
| Comment on a picture | The picture and this conversation, not the note |
| Record a voice note, or choose **Transcribe** | Only the sound. Not the note, and not the name of the file |
| Generate a picture or icon | Only your description |
| Ask for an emoji | Only the words that you typed |

> [!IMPORTANT]
> The assistant can search and read **your whole vault** to answer. A mention or a selection helps it, but is no lock. Use a provider that you would trust with all your notes.

## Other places

- **Web search:** the search words go to Brave or to your SearXNG server.
- **Web pages:** your server opens them, not your browser. The page sees the address of your server, and none of your sign-ins.
- **[MCP servers](mcp-servers.md#what-the-server-sees)** that you added and mention with `@`: they get what the model writes into a call, and that can be text from your notes. The provider gets their answers. Without a mention, they get nothing.

## What it can't do

- It can't write files on the server. Changes go through your browser, which checks them first, and you can undo them.
- It can't run programs on your server.
- It can't use an MCP server that you don't mention in the message, and asks you before a tool there may change something.
- It can't see your password, your settings or your keys.

## Keep notes away from AI

There is no setting for single notes. You can:

- Turn AI off on a device in **Settings**.
- Not set up a provider, and use only [comments and notes](../write/first-note.md) without answers.
- Run a [model of your own](set-up.md#1-get-a-key), so that nothing leaves your machines.
- Keep your voice on your server: uncheck **Voice** for the model in **Settings → AI → Manage models**. You can still record, without the text.
- Give an outside [agent](../agents/connect.md#permissions) only one folder.

How long a provider keeps your data is up to its terms. Read them before you send something private.
