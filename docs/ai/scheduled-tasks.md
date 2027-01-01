---
title: Automations
description: Let the assistant in Folio run instructions on a schedule, such as collecting open tasks every weekday at 8.
---

An **automation** is a scheduled instruction in Folio's hidden `Automations` folder. Your server runs it even when no browser is open: to collect open tasks each morning, sum up the week on Friday, or [look something up on the web](set-up.md#add-web-search) once a month.

Click the **Automations** clock icon at the bottom of the sidebar to view, toggle or create automations.

## Ask for one

Say in the [chat](chat.md) what you want, how often, and where it goes:

> Every weekday at 8, list my open tasks in Today.

![The assistant made the automation Open tasks. Below its answer are the schedule, the note that it writes to, and when it runs next](../images/task-in-chat.webp)

The assistant writes the automation and turns it on. Below its answer you see when it runs next. Click its name to read it, change it or turn it off.

If you want to look at an automation before it runs, turn off **Settings → AI → Work without asking**. Then there is a button **Turn on** below the answer, and nothing runs before you choose it.

## Make one yourself

1. Click the **Automations** clock icon at the bottom of the sidebar and choose **New automation** (or create a note in the hidden `Automations` folder). Write what the assistant should do.
2. Choose **Schedule** above the title. If you don't see it, point at the title.
3. Choose when it runs, and the note or folder that it **Writes to**. That can be a new one.
4. Choose **Save and turn on**, or **Save** to turn it on later.

Nobody answers questions during a run, so the instruction has to say everything. Say also what happens to the text of the last run:

- “Replace the list from the last run.”
- “Add a heading with the date, and the news below it.”
- “Make a new note for each week”, with a folder in **Writes to**

`{{date}}` and `{{time}}` work in the text. An automation can also load your [skills](skills.md) during a run. Other blanks don't work.

> [!TIP]
> Turn it on and try it with **Run now**. If you don't like the result, [undo it](#undo-a-run), change the text and run it again.

## See how it goes

At the top of its note you see when it runs, what it writes to, and how the last run went. If it writes to a folder, there are links to the notes that the last run made or changed.

![The automation Open tasks with its next run, its last result, a pencil, Run now and a switch](../images/scheduled-task.webp)

- The pencil, **Edit schedule**, changes the times and the note.
- **Run now** starts it at once. The next run on the schedule stays.
- The switch turns the automation off, also while it runs. Then this run changes nothing in your notes.

The clock at the bottom of the sidebar, **Automations**, lists all of them and lets you create new ones.

![The list Automations with three entries: one is paused and offers Review, one is on, and one is off](../images/scheduled-tasks.webp)

To delete an automation, move its note to the trash. This also stops a run that is under way. If you restore it, turn it on again.

## What a run can change

A run can read all your notes, but it changes **only the note or folder that you named**. There it adds notes, changes text and fills [sheets](../write/sheets.md). It can't delete, move or rename anything, write comments, draw on a canvas, or change your [skills](skills.md), your automations, your [project notes](projects.md) and the [instructions of a note](projects.md#instructions-for-one-note). Folio itself makes sure of that.

- **If a run fails,** your notes stay as they were, because it saves its changes only at the end. If something goes wrong just then, some can be there already, and the automation says so.
- **If you write at the same time,** Folio brings both together, as with [two devices](../devices/offline.md#two-devices-one-note).
- **If you rename the note or folder,** also by giving the note an emoji as its icon, change it in the automation too. Otherwise the next run makes a new one with the old name.

### Undo a run

Open the note, choose **Version history** and go back to the version before the one with the label **Automation**. See [Version history](../organize/version-history.md).

## When it pauses

**You decide what runs.** Only you can turn an automation on, or the assistant when you ask for it in the chat. A file that you import, a Git sync or an [agent](../agents/connect.md) can't.

An automation pauses, and a dot at the clock in the sidebar tells you, when

- **something else changed it:** an agent, Git or another program changed the automation, a [skill](skills.md), a [project note](projects.md) that it follows, or the [instructions](projects.md#instructions-for-one-note) of the note that it writes to. The assistant counts too, if it doesn't [work without asking](#ask-for-one).
- **it failed** three times in a row.

The automation shows the reason. Read the note, then choose **Continue** or **Turn off**. What you change yourself in Folio counts at once and doesn't pause it.

## Use MCP servers

If you [set up a server](mcp-servers.md), an automation can use it like the chat. Say in its text what it should do there.

> [!WARNING]
> Nobody is asked during a run. It can send text from your notes to the service, and change things there.

If you turned off [Work without asking](mcp-servers.md#be-asked-first), an automation can use only the servers that you check below **May use** in its schedule. When you turn it on, Folio lists the tools that may change something there. Check the ones that this task may use. Tools that only read always work, and all others are declined during a run.

What a tool did on another server can't be undone in Folio, and it stays when the run fails later.

## Write it by hand

The schedule is in the [properties](../write/properties-and-views.md) of the note:

```markdown
---
description: What is open today
schedule: every weekday at 8:00
writes: Today.md
servers: [Tracker]
---

Collect the open tasks from all notes and @Tracker. Replace the list in the note,
most urgent first, and link each to its note.
```

| Property | Meaning |
| --- | --- |
| `schedule` | When it runs, in English. See below |
| `writes` | A note, which ends in `.md`, or a folder. Paths start at the top of your vault |
| `servers` | The MCP servers that it needs. If you want to be asked first, it can't use others |

These are the forms of a schedule:

- `every day at 8:00`, `every weekday at 8:00 and 17:30`
- `every Monday and Thursday at 9:00`
- `every month on the 1st at 7:30`, `every month on the last day at 18:00`
- `every hour`, `every 2 hours`, `every 30 minutes`. The steps are 15, 20 or 30 minutes, or 1, 2, 3, 4, 6, 8 or 12 hours

A schedule for one date only doesn't work, and neither do lines of cron.

## Times

The times are those of your **server**. With Docker that is UTC, until you set your time zone in `.env`, for example `TZ=Europe/Berlin`. If it is another one than on your device, Folio shows its name beside the time.

- **When the server was off,** an automation that was missed runs once when it is back, no matter how often it was missed.
- **When the clocks change,** a time that is skipped in spring comes an hour later, and one that comes twice in autumn counts once.
- An automation never runs twice at the same time.

## Costs and limits

Each run costs about as much as a question in the chat that reads the same notes, with your default model and thinking level. An automation that runs every 15 minutes asks 96 times a day. To keep the cost low, name the notes or the folder in the prompt, or say that only what changed since the last run counts.

| What | Limit |
| --- | --- |
| Time between two runs | 15 minutes or more |
| Tasks at the same time | 2. The next one waits |
| One run | 2 hours, and [as much as one question](set-up.md#limit-how-long-the-assistant-works) |
| MCP servers in one automation | 4 |

What goes to your provider is the same as [in the chat](privacy.md).
