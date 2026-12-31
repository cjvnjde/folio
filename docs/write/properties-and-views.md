---
title: Properties and views
description: Add properties such as a status or a date to your notes in Folio, and list notes and open tasks in views that update themselves.
---

## Properties

Properties are facts about a note: a status, a date, a budget. Hover over the title and choose **Add properties**. If a note has some, click **Properties** below the title to open them.

![The properties of a note about a hike: status, date, budget and tags](../images/properties.webp)

Each has a name, a type and a value. The names and values of your other notes are offered while you type, and so are the [names that Folio knows](#properties-that-folio-knows). Separate the items of a list with commas. In the file, they are YAML at the top, as in Obsidian and many other tools:

```markdown
---
status: planned
when: 2027-07-02
tags: [trip, hiking]
---
```

A longer text wraps. Press <kbd>Shift</kbd> <kbd>Enter</kbd> for a new line, and <kbd>Enter</kbd> when you are done.

### Properties that Folio knows

You can choose any name. These do something in Folio, so the list of names offers them first, also when no note has them yet:

| Property | In | What it does |
| --- | --- | --- |
| `tags` | Any note | [Tags](links-and-tags.md#tags) that are not in the text |
| `description` | Any note | [Says what it is for](#say-what-a-note-or-folder-is-for) |
| `instructions` | Any note | [Says how to work with it](#instructions-for-a-note) |
| `spelling` | Any note | `false` turns off the [spell check](spelling.md#turn-it-off-for-one-note) for the note |
| `folder` | [Templates](templates.md#for-a-whole-folder) and [skills](../ai/skills.md#properties) | Sets which folders start from the template or auto-load the skill |
| `manual`, `servers` | [Skills](../ai/skills.md#properties) | Keep a skill slash-only or declare its MCP servers |
| `schedule`, `writes`, `servers` | [Automations](../ai/scheduled-tasks.md#write-it-by-hand) | Run an automation on a schedule |

### Say what a note or folder is for

Give a note the property `description`, with a sentence or two about what it is for. Folio shows them beside the file tree while the mouse rests on the note. On a touchscreen, press and hold the note: they are at the top of its menu.

```markdown
---
description: First try with six people. Only kept because of the method.
---
```

A folder shows the description of its [project note](../ai/projects.md). Without one, it shows the first sentence of that note.

### Instructions for a note

Give a note the property `instructions` to say how to work with it. It is for everyone who edits the note, and the [assistant follows it](../ai/projects.md#instructions-for-one-note) too:

```markdown
---
instructions: |
  Keep the table sorted by date.
  Write the distance in kilometres.
---
```

Type `@` in it to name an [MCP server](../ai/mcp-servers.md) that the assistant should use for this note.

A [template](templates.md) can have it as well. Then each note made from it starts with these instructions.

## Views

A view lists other notes, or the tasks in them. Type `/view`. It is always up to date, and works offline with the notes on your device. It leaves out your [templates](templates.md), [skills](../ai/skills.md) and [automations](../ai/scheduled-tasks.md), unless you choose their folder.

![A table of trips with date, status and budget, and the toolbar of the view](../images/dynamic-view.webp)

To change a view, point at it and press **Edit view** in its corner:

| Choose | To |
| --- | --- |
| **Table**, **List**, **Board**, **Cards** or **Calendar** | Change how it looks. The other settings stay |
| **Notes** or **Tasks** | Set what it lists, from one folder or all |
| **Columns** or **Properties** | Choose the properties that show, and **Edited** for the day of the last edit. Drag them into order |
| **Filter** | Keep only notes with a value, such as `status` is `planned`. A note has to match all filters |
| **Group** | Put rows with the same value together. Drag the groups into order, and hide some with the eye |
| **Date** | Choose the property with the day of each note, for a calendar |
| **Sort** | Set the order, and how many rows show at most |

In a filter for `tags`, a [tag in the text](links-and-tags.md#tags) counts too, and `trip` also finds `#trip/hiking`. A click on the name of a group closes it.

A view can be wider than the text, up to the width of the page. Drag the mark at its bottom right corner, or the line that shows near a side. This works [as with a picture](pictures.md#look-closer-resize-move), and a double-click goes back.

### Change notes in a view

In a table, click a value to change it. The arrow keys go from cell to cell, and <kbd>Enter</kbd> opens one. In a view of tasks, tick a task and it is ticked in its note. The name, folder and last edit of a note can't be changed here.

The change goes into the other note at once, also offline, and is in its [version history](../organize/version-history.md). **Undo** in the message at the bottom takes it back, and so does <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd>.

### Board

![A board of trips with the columns idea, planned and booked, and a card on its way to another column](../images/board.webp)

A board has a column for each value of a property, which is `status` until you choose another one in **Group**. Notes without the property are in a column of their own at the end.

- **Move a card:** drag it to another column, and the property in its note changes. On a phone, hold the card first. Or press its `···` button and choose where it moves.
- **Add a note:** **New note** below a column creates one with that value, in the folder of the view, or beside this note if the view shows all folders. It also gets what the filters ask for, so that it stays in the view.
- **Move a column:** drag it by its name. On a phone, hold the name first. <kbd>Escape</kbd> cancels, and <kbd>Ctrl/⌘</kbd> <kbd>Z</kbd> puts it back.
- **Change the columns:** in **Group**, hide some, or add one that has no notes yet. You can also move them there, with the arrow keys too.
- **Resize:** a long board scrolls. The mark at its corner makes it higher or lower as well as wider, and the line at the bottom changes only its height.

A board of tasks has the columns **Open** and **Done**.

### Cards

![Trips as cards, with a picture or the first words of the note](../images/cards.webp)

Cards show the first picture of each note, its name and the chosen properties. A note without a picture shows how its text begins. Click a card to open the note.

### Calendar

![A calendar with the trips of July](../images/calendar.webp)

A calendar shows a month with each note on the day of a property. That is `date`, or another property with dates if no note has that one, until you choose one in **Date**. **Edited** shows what you worked on each day. The arrows go to the months before and after, and **Today** comes back. To go further, click the name of the month and choose another one. A click on the year there shows other years. A dot marks the months and years that have notes.

Drag a note to another day to change the date in the note. Click a day for the list of its notes. There you can also change a date without dragging, and create a note for that day.

On a phone, or where there is little room, the days have marks, and the notes of the chosen day are below the month. Hold a note to drag it to another day.

### Example: all open tasks

A view is a few lines in the note, which the `</>` button shows. You can also write them yourself:

````markdown
```folio-view
source: tasks
layout: list
columns: [task, note]
filters: {done: false}
sort: note
```
````

### Example: trips by date

````markdown
```folio-view
source: notes
layout: table
folder: Trips
columns: [note, when, status]
filters: {tags: trip}
sort: when
```
````

| Setting | Values |
| --- | --- |
| `source` | `notes` or `tasks` |
| `layout` | `table`, `list`, `board`, `cards` or `calendar` |
| `folder` | One folder. Leave it out for all |
| `columns` | Properties, or `note`, `edited`, `path`, `folder`, and for tasks `task` and `done`. Up to 20 |
| `filters` | A value for each property |
| `sort` | A column. A minus before it turns the order around |
| `limit` | 1 to 500 rows. 100 if you leave it out |
| `date` | The property with the day of a note in a calendar. If you leave it out, `date`, or another one with dates if no note has that |
| `group` | A property. The rows are in groups by its values, and a board has a column for each. A board without it uses `status`, or `done` for tasks |
| `order` | The groups that come first, such as `[planned, booked]`. `""` stands for the notes without a value. A column in this list also shows when it is empty |
| `hidden` | The groups that don't show |
