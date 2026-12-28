---
title: Saved prompts
description: Save what you often ask the assistant in Folio, use it again with a slash, and fill in the blanks. Each prompt is an ordinary note.
---

Save a request that you make often, and use it again in any note. A saved prompt is an ordinary note in a folder named `Prompts` at the top of your vault.

![The saved prompts above the field of the chat, with a description beside each name](../images/prompts.webp)

## Use one

1. Type `/` in the chat or a [comment](comments.md) and a part of the name, or `/prompt` for all. The **+** button shows them too.
2. Choose one. Its text goes into your message.
3. Add what you like: your own words, a [passage, a picture](chat.md#point-to-something) or a [file](chat.md#point-to-a-note-or-a-file). Then send it.

You always see what you send, and the chat keeps it. If you change, rename or delete the prompt later, your old messages stay as they were.

The commands of the chat come first in the list. If a prompt has the name of one, such as `Model`, you find it below the line.

## Save one

- **From a message that you sent**, choose the bookmark under it, **Save as prompt**, and give it a name. The bookmark shows when you point at the message, or tap it on a phone.
- **Ask for it:** “Save this as a prompt.” The assistant leaves out what was only true this time.
- **Write it yourself:** make a note in `Prompts`. While you have none, **New prompt** in the list starts one with an example.

Change a prompt like any other note. Folders inside of `Prompts` work too.

## Write one

```markdown
---
description: Decisions, and who does what
---

Turn this note into minutes for {{Who reads it?}}. Start with the decisions.
Then list the tasks with a name and a date. Today is {{date}}.
```

The property `description` is the line beside the name in the list. You can leave it out.

Words in double braces are **blanks**, as in [templates](../write/templates.md#write-a-template). The first one is selected when you choose the prompt. Type over it, and press <kbd>Tab</kbd> or <kbd>Enter</kbd> for the next. With <kbd>/</kbd> or <kbd>@</kbd>, a blank takes the selected text or a file. After the last one, <kbd>Enter</kbd> sends the message.

`{{date}}`, `{{time}}` and `{{title}}` fill in themselves. `{{title}}` is the note that is open.

A file that the prompt always needs can be in its text: `Compare this note with @Plans/Budget.md`. Write the new path there if you move the file. An [MCP server](mcp-servers.md) works the same way: `List my issues in @Tracker`.

## Run one by itself

A prompt without blanks can also run on a schedule, such as every weekday at 8. Choose **Schedule** above its title. See [Scheduled tasks](scheduled-tasks.md).

## In other AI apps

[Agents that you connect](../agents/connect.md) can use the same prompts. In Claude Code, type `/` and a part of the name.

> [!NOTE]
> A saved prompt speaks for you. Read one that somebody else wrote before you send it.
