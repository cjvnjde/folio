---
title: Scheduled tasks
description: Let the assistant in Folio do something again and again by itself, such as a list of open tasks every weekday at 8. Ask for it in the chat or write it yourself. A task writes to one note or folder only.
---

A scheduled task is a [saved prompt](saved-prompts.md) with a schedule. Folio runs it by itself on your server, also when no browser is open. It can collect your open tasks each morning, sum up the week on Friday, or [look something up on the web](set-up.md#add-web-search) once a month.

You need a [provider](set-up.md) for it, as for the chat.

## Ask for one

Say in the [chat](chat.md) what you want, how often, and where it goes:

> Every weekday at 8, list my open tasks in Today.

![The assistant made the task Open tasks. Below its answer are the schedule, the note that it writes to, and when it runs next](../images/task-in-chat.webp)

The assistant writes the prompt and turns the task on. Below its answer you see when it runs next. Click its name to read the prompt, change it or turn the task off.

If you want to look at a task before it runs, turn off **Settings → AI → Work without asking**. Then there is a button **Turn on** below the answer, and nothing runs before you choose it.

## Make one yourself

1. Open a note in the folder `Prompts`, or [make a new one](saved-prompts.md#save-one). Write what the assistant should do.
2. Choose **Schedule** above the title. If you don't see it, point at the title.
3. Choose when it runs, and the note or folder that it **Writes to**. That can be a new one.
4. Choose **Save and turn on**, or **Save** to turn it on later.

Nobody answers questions during a run, so the prompt has to say everything. Say also what happens to the text of the last run:

- “Replace the list from the last run.”
- “Add a heading with the date, and the news below it.”
- “Make a new note for each week”, with a folder in **Writes to**

`{{date}}` and `{{time}}` work in the text. Other [blanks](saved-prompts.md#write-one) don't.

> [!TIP]
> Try it with **Run now**. If you don't like the result, [undo it](#undo-a-run), change the prompt and run it again.

## See how it goes

At the top of the prompt you see when it runs, what it writes to, and how the last run went. If it writes to a folder, there are links to the notes that the last run made or changed.

![The task Open tasks with its next run, its last result, a pencil, Run now and a switch](../images/scheduled-task.webp)

- The pencil, **Edit schedule**, changes the times and the note.
- **Run now** starts it at once. The next run on the schedule stays.
- The switch turns the task off, also while it runs. Then this run changes nothing in your notes.

The clock at the bottom of the sidebar, **Scheduled**, lists all of them. It shows only when you have one.

![The list Scheduled with three tasks: one is paused and offers Review, one is on, and one is off](../images/scheduled-tasks.webp)

To delete a task, move its note to the trash. If you restore it, turn it on again.

## What a run can change

A run can read all your notes, but it changes **only the note or folder that you named**. There it adds notes and changes text. It can't delete, move or rename anything, write comments, draw on a canvas, or write to your saved prompts or [project notes](projects.md). The limit is in Folio itself, not only in what the assistant is told.

A run saves its changes at its end. If it fails before that, your notes stay as they are. What you write at the same time stays too: Folio brings both together, as with [two devices](../devices/offline.md#two-devices-one-note).

If you rename the note or folder, change it in the task too. Otherwise the next run makes a new one with the old name.

### Undo a run

Open the note, choose **Version history** and go back to the version before the one with the label **Scheduled task**. See [Version history](../organize/version-history.md).

## When it pauses

**You decide what runs.** The switch is not in the note but on your server, so a file that you import, a Git sync or an [agent](../agents/connect.md) can't turn a task on. Only you can, and the assistant when you ask for a task in the chat.

If something else changes the prompt, its schedule, what it writes to or its servers, the task pauses. That can be an agent, Git or another program, and also the assistant when it doesn't [work without asking](#ask-for-one). Read the note, then choose **Continue** or **Turn off**. What you change yourself in Folio counts at once and doesn't pause it.

The same goes for the [project notes](projects.md) around the note or folder that it writes to, because a run follows them too. Only what the assistant changes there for you doesn't pause it, unless it has to ask first.

A task also pauses after it failed three times in a row. A dot at the clock in the sidebar tells you, and the task shows the reason.

## Use MCP servers

If you [set up a server](mcp-servers.md), a task can use it like the chat. Say in the prompt what it should do there.

> [!WARNING]
> Nobody is asked during a run. It can send text from your notes to the service, and change things there.

If you turned off [Work without asking](mcp-servers.md#be-asked-first), a task can use only the servers that you check below **May use** in its schedule. When you turn it on, Folio lists the tools that may change something there. Check the ones that this task may use. Tools that only read always work, and all others are declined during a run.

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
- `every hour`, `every 2 hours`, `every 30 minutes`

A schedule for one date only doesn't work, and neither do lines of cron.

## Times

The times are those of your **server**. With Docker that is UTC, until you set your time zone in `.env`, for example `TZ=Europe/Berlin`. If it is another one than on your device, Folio shows its name beside the time.

- **When the server was off,** a task that was missed runs once when it is back, no matter how often it was missed.
- **When the clocks change,** a time that is skipped in spring comes an hour later, and one that comes twice in autumn counts once.
- A task never runs twice at the same time.

## Costs and limits

Each run costs about as much as a question in the chat that reads the same notes, with your default model and thinking level. A task that runs every 15 minutes asks 96 times a day.

| What | Limit |
| --- | --- |
| Time between two runs | 15 minutes or more |
| Tasks at the same time | 2. The next one waits |
| One run | 2 hours, and [as much as one question](set-up.md#limit-how-long-the-assistant-works) |
| MCP servers in one task | 4 |

A run can read as much as it needs, and you pay for it each time. To keep that low, name the notes or the folder in the prompt, or say that only what changed since the last run counts.

What goes to your provider is the same as [in the chat](privacy.md).
