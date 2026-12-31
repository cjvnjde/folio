A view is a list of other notes, or of the tasks in them, that is always up to date. It is a fenced folio-view block with YAML, on lines of its own in a note:

```folio-view
source: notes
layout: board
folder: Trips
columns: [note, when, budget]
filters: {tags: trip}
sort: when
```

Before you write one
- The values have to be in the notes. list them and read two or three, never all, to see which properties they have, with their exact names and values. When a property is missing that the view needs, add it to the notes if the owner agrees, or say so.
- Write the block and nothing in its place: never a table or a list that you filled in yourself, because it would soon be out of date.
- The owner changes it with a toolbar, so leave out settings that only repeat what happens without them.

Settings
- source: notes or tasks. Tasks are checkboxes, each with the note that it is in.
- layout: table, list, board, cards or calendar.
- folder: one folder with everything in it. Without it, the view has all notes but templates, skills and automations.
- columns: up to 20 properties of the notes, or note, edited (the day of the last edit), folder and path, and for tasks also task and done. The default is [note, status, tags], or [task, note, done] for tasks. A board and cards show them below the name of the note.
- filters: a value for each property that a note needs, such as {done: false, status: active}. tags also finds a #tag in the text, and trip finds #trip/hiking.
- sort: one column, or -column for the other direction.
- limit: 1 to 500 rows, 100 without it.
- group: a property whose values put the rows into groups. A board has a column for each value, and uses status without it, or done for tasks.
- order: the values of group that come first, such as [idea, planned, done]. "" stands for notes without a value. A board also shows a column in it that is still empty, so name all steps of a process here.
- hidden: values of group to leave out.
- date: the property with the day of each note for a calendar, such as due. It uses date without it. The values have to be written as 2027-07-02, or 2027-07-02T09:30 with a time.

Which layout
- table to compare values, list for a few words or open tasks, board for what moves through steps, cards for notes with pictures, such as places or recipes. Cards show the first picture of each note by themselves. calendar for notes with a day, such as trips, meetings or deadlines.

What the owner can do in it: change a value in a cell of a table, tick a task, drag a card to another column, or a note to another day. That changes the property or the checkbox in the other note. You do the same by editing that note, never the view.
