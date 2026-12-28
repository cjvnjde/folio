---
title: Templates
description: Start notes in Folio from templates with blanks to fill in, dates and properties, also automatically for a folder.
---

A template is an ordinary note in a folder named `Templates` at the top of your vault. Write one there, or open a note that you like and choose **Save as template** in the menu next to its name.

## Use a template

- **In a new note**, choose one under **Or start from a template**. Hover over a name to see the note first.
- **Anywhere in a note**, type `/` and a part of its name, or `/template` for all.
- **For every new note in a folder**, add the property `folder` to the template.

![A new note with two templates to choose from, and a preview of the trip plan](../images/template.webp)

## Write a template

```markdown
---
folder: Trips
tags: [trip]
---

**Where:** {{Where to?}}
**Planned on:** {{date}}

- [ ] Book the journey
- [ ] {{Something to reserve}}
```

Words in double braces are **blanks**. The first one is selected when you use the template: type over it, and press <kbd>Tab</kbd> for the next. A blank that you skip stays there for later. In a property, a blank leaves the value empty.

| Write | You get |
| --- | --- |
| `{{date}}` | Today, as `2026-12-22` |
| `{{time}}` | Now, as `09:05` |
| `{{title}}` | The title of the note |
| `{{date:D MMMM YYYY}}` | `22 December 2026`. Here are [all formats](https://day.js.org/docs/en/display/format) |

## For a whole folder

With `folder: Trips`, every new note in `Trips` and its subfolders starts from this template. Use a list for several folders, or `/` for the whole vault. If several fit, the one for the closest folder is used. Only a [project note](../ai/projects.md) always starts empty.

The other properties go into the new note. If the note has some already, it keeps its own values.

The [assistant](../ai/chat.md) can also make templates, and start notes from them: “Create a note for our weekend in Porto from the trip template.”

For requests to the assistant that you make often, there are [saved prompts](../ai/saved-prompts.md). They have the same blanks.
