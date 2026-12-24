---
title: Properties and views
description: Add properties such as a status or a date to your notes in Folio, and list notes and open tasks in views that update themselves.
---

## Properties

Properties are facts about a note: a status, a date, a budget. Hover over the title and choose **Add properties**.

![The properties of a note about a hike: status, date, budget and tags](../images/properties.webp)

Each has a name, a type and a value. Separate the items of a list with commas. In the file, they are YAML at the top, as in Obsidian and many other tools:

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

Click the view for its toolbar:

- **Table** or **List** changes how it looks.
- **Notes** or **Tasks** is what it lists, from one folder or all.
- **Columns** adds properties as columns, and **Edited** for the day of the last edit. Drag them into order.
- **Filter** keeps the notes with a value, such as `status` is `planned`. A note has to match all filters. For `tags`, a [tag in the text](links-and-tags.md#tags) counts too, and `trip` also finds `#trip/hiking`.
- **Sort** has the order, and the most rows to show.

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
| `layout` | `table` or `list` |
| `folder` | One folder. Leave it out for all |
| `columns` | Properties, or `note`, `edited`, `path`, `folder`, and for tasks `task` and `done`. Up to 20 |
| `filters` | A value for each property |
| `sort` | A column. A minus before it turns the order around |
| `limit` | 1 to 500 rows. 100 if you leave it out |
