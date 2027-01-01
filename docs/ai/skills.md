---
title: Skills
description: Save reusable workflows and instructions in Folio's hidden Skills folder so the assistant loads them automatically or when you type /.
---

A **skill** is a reusable instruction or workflow for the assistant. Unlike a [project note](projects.md) (which is always active for a folder), a skill loads only when it fits your request or when you invoke it with `/`.

Skills live in a hidden `Skills` folder at the top of your vault. Click the **Skills** icon at the bottom of the sidebar to browse or create them (or choose **Show hidden** in the file tree menu to see the folder directly).

## Single note or folder

- **Single note:** `Skills/Meeting notes.md` — best for most workflows. Subfolders such as `Skills/Writing/Press release.md` work for grouping.
- **Folder skill:** `Skills/Literature review/Skill.md` (or `SKILL.md`) with companion reference notes, checklists or examples beside it. Only `Skill.md` is listed as a skill; the other files stay companions that the assistant reads when needed.

If a note and a folder have the same name, Folio uses the folder.

## Properties

Configure a skill using the note's [properties](../write/properties-and-views.md#properties):

```markdown
---
description: Turn rough notes into minutes with decisions and action items.
folder: [Work, Clients]
manual: false
servers: [Tracker]
---

Start with **Decisions**, then **Open questions**, then tasks with owners and dates.
```

| Property | What it does |
| --- | --- |
| `description` | Tells the assistant when to load this skill automatically, and shows beside its name in `/` |
| `folder` | Optional folder or list of folders (for example `Work` or `[Work, Clients]`) where automatic loading applies. Leave out (or `/`) for all folders |
| `manual` | Check to prevent automatic loading so the skill runs only when invoked with `/` |
| `servers` | Optional list of [MCP servers](mcp-servers.md) this skill uses. You can also mention `@Server` in the body |

`{{date}}`, `{{time}}` and `{{title}}` expand when the skill loads.

## Use a skill

- **Automatic:** When a skill has a `description` (and `manual` is not checked) and its `folder` matches where you are working, the assistant sees its name and description and loads it on its own when relevant.
- **Explicit with `/`:** Type `/` in the chat or a [comment](comments.md) — your skills appear right below the chat commands, with in-scope skills first. Picking one inserts a `/Skill` chip; add any follow-up instructions after it (or press <kbd>Enter</kbd> right away).

![Typing / in the chat shows your skills directly below chat commands](../images/skills.webp)

Every skill loaded or invoked appears as a step inside **Worked for …** with a link to its note.

## Create or update with the assistant

Ask in chat: *"Turn how we just formatted these notes into a skill for my Work folder"* or *"Update my Meeting notes skill to put owners in bold."* The assistant creates or edits notes in `Skills/` only when you ask.

To use a skill from the web, give it the link: *"Save this skill from GitHub."* The assistant reads it and writes a version for Folio. It never copies the text into `Skills/` as it is, because it would follow every word of it.

## In other AI apps

[Connected agents](../agents/connect.md) can discover and load your skills with `use_skill`, and also see them as MCP slash commands (for example `/` in Claude Code).

> [!NOTE]
> A skill speaks for you. Review any skill someone else wrote before adding it to `Skills/`.
