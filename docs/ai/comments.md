---
title: Comments
description: Comment on a passage, table, diagram or picture in Folio, and get an answer or a change from AI right there.
---

A comment is a small conversation about one place in a note. Select text and choose **Comment**, or press <kbd>Ctrl/⌘</kbd> <kbd>Alt</kbd> <kbd>M</kbd>. Tables, diagrams, code and pictures have a comment icon.

![A comment beside a passage, with a question and the answer of the assistant](../images/comment.webp)

With AI on, the assistant answers each comment. Ask something, or tell it what to do: “Make this friendlier”, “Add a column with prices”, “Swap these two steps in the diagram”.

A comment is about the place that you selected, but the assistant can do nearly the same there as in the [chat](chat.md). It can change the rest of the note and other notes, search the web, draw on a [canvas](../write/canvases.md), fill a [sheet](../write/sheets.md) and use your [MCP servers](mcp-servers.md): “Use the same wording in the summary at the top”, “Create an issue for this in @Tracker”.

- You can [dictate](../write/voice-notes.md#dictate-into-the-chat-or-a-comment) a comment with the microphone next to the send button.
- The assistant can answer several comments at once, also while it works in the chat of the note. In one comment, your next reply has to wait for the answer.
- Without a connection or a provider, your comment is saved without an answer.
- If you [turn AI off](set-up.md#turn-it-off) in **Settings → AI**, comments are hidden on all your devices (unless **Sync view and settings** is off there).

## Write a comment

The field works like the one of the chat. Your text gets its [formatting](../write/formatting.md) while you write, <kbd>Enter</kbd> sends it, and <kbd>Shift</kbd> <kbd>Enter</kbd> starts a new line.

- **`@`** names a note, a file, a folder or an MCP server.
- **`/`** or the plus shows your [skills](skills.md), and adds a file from your vault or your device. You can also drop or paste files.

Use the chat for longer work. Only there, you can choose another model, point to several places, change a message or ask again, and send the next message while the assistant still works. It also makes a plan there, asks you questions and [remembers](memory.md) things.

## Work with comments

- **Answer:** click the comment or the highlighted text, and write.
- **Compare:** rest the mouse on an answer that changed the text, then on the icon below it. A click keeps the changes open.
- **See what it did:** click the line above an answer, such as **Worked for 8 s**. The list has the other notes that it changed, and what it sent to an MCP server.
- **Done:** the check mark of an open comment resolves it and removes the highlight.
- **All comments:** the button at the top right counts them and opens the list, with the passage and the last message of each. A click opens the whole conversation, and one more closes it. Search there to find resolved ones and open them again. Once all are resolved, **Comments** is in the menu next to the name of the note.
- **When you wrote it:** rest the mouse on your message.
- **Delete:** choose **Delete thread** in the menu with the three dots. The comment and its replies are gone for good.
- **Share with the chat:** copy the link of a comment and paste it into the [chat](chat.md).

If the text of a comment changes, the highlight moves along. If the text is gone, the comment stays in the list. To put it on another text, open it, choose **Reattach to a passage**, select the text and choose **Reattach here**.

> [!NOTE]
> Comments are not in the Markdown file. They are stored next to your notes, so they are part of a [Git copy](../maintain/git.md).
