---
title: Properties and views
description: Add properties such as a status or a date to your notes in Folio, and list notes and open tasks in views that update themselves.
---

## Properties

Properties are facts about a note: a status, a date, a budget. Hover over the title and choose **Add properties**.

![The properties of a note about a hike: status, date, budget and tags](../images/properties.webp)

Each has a name, a type and a value. The names and values of your other notes are offered while you type. Separate the items of a list with commas. In the file, they are YAML at the top, as in Obsidian and many other tools:

```markdown
---
status: planned
when: 2027-07-02
tags: [trip, hiking]
---
```

## Views

A view lists other notes, or the tasks in them. Type `/view`. It is always up to date, and works offline with the notes on your device. It leaves out your [templates](templates.md) and [saved prompts](../ai/saved-prompts.md), unless you choose their folder.

![A table of trips with date, status and budget, and the toolbar of the view](../images/dynamic-view.webp)

To change a view, point at it and press **Edit view** in its corner. A click on a heading, or on the number of notes below it, opens the same toolbar:

- **Table**, **List**, **Board**, **Cards** or **Calendar** changes how it looks. The other settings stay when you change it.
- **Notes** or **Tasks** is what it lists, from one folder or all.
- **Columns** adds properties as columns, or **Properties** what shows in a list and on cards, and **Edited** for the day of the last edit. Drag them into order.
- **Filter** keeps the notes with a value, such as `status` is `planned`. A note has to match all filters. For `tags`, a [tag in the text](links-and-tags.md#tags) counts too, and `trip` also finds `#trip/hiking`.
- **Group** puts rows with the same value together, such as all trips with the same `status`. Drag the groups into order, and hide some with the eye. A click on the name of a group closes it on this device.
- **Date** is there for a calendar, in place of **Group**. It has the property with the day of each note.
- **Sort** has the order, and the most rows to show.

### Change notes in a view

A view writes dates in the way of your language, such as *Jul 2, 2027* for `2027-07-02`. In a table, click a value to change it. The field fits the property: a text or a list offers what your other notes have, and a date, a number and a checkbox have fields of their own. The arrow keys go from cell to cell, and Enter opens one. The name, folder and last edit of a note can't be changed here.

In a view of tasks, tick a task and it is ticked in its note.

The change goes into the other note at once, also offline, and is in its [version history](../organize/version-history.md). Only that value changes in the file. **Undo** in the message at the bottom takes it back, and so does ⌘Z or Ctrl+Z while the view has the focus.

### Board

![A board of trips with the columns idea, planned and booked, and a card on its way to another column](../images/board.webp)

A board has a column for each value of a property, which is `status` until you choose another one in **Group**. Notes without the property are in a column of their own at the end.

Drag a card to another column to change the property in its note. A pale copy shows where it will be, which follows **Sort**. On a phone, hold the card first. Without dragging, press the `···` button of a card and choose where it moves.

**New note** below a column creates one with that value, in the folder of the view. It also gets what the filters ask for, so that it stays in the view.

A column stays when you move its last card away, so that you can move one back.

In **Group**, drag the columns into order, hide some, and add a column that has no notes yet.

A board of tasks has the columns **Open** and **Done**.

A long board scrolls. Drag the mark at its bottom right corner to make it higher or lower.

### Cards

![Trips as cards, with a picture or the first words of the note](../images/cards.webp)

Cards show the first picture of each note, its name and the chosen properties. A note without a picture shows how its text begins. Click a card to open the note.

The pictures load when you scroll to them, and offline if they are on your device.

### Calendar

![A calendar with the trips of July](../images/calendar.webp)

A calendar shows a month with each note on the day of a property. That is `date` until you choose another one in **Date**. **Edited** shows what you worked on each day. The arrows go to the months before and after, and **Today** comes back.

Drag a note to another day to change the date in the note. A time after the date, such as in `2027-07-02T09:30`, stays as it is.

Click a day for the list of its notes. There you can also change a date without dragging, and create a note for that day.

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
| `date` | The property with the day of a note in a calendar. `date` if you leave it out |
| `group` | A property. The rows are in groups by its values, and a board has a column for each. A board without it uses `status`, or `done` for tasks |
| `order` | The groups that come first, such as `[planned, booked]`. `""` stands for the notes without a value. A column in this list also shows when it is empty |
| `hidden` | The groups that don't show |
