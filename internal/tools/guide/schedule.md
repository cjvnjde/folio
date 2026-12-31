An automation (scheduled task) is a note in the hidden top folder Automations that Folio runs by itself on its server, also when the owner is away:

```markdown
---
description: What is open today
schedule: every weekday at 8:00
writes: Today.md
---

Collect all open tasks from my notes. Write them to the page as a checklist with the most urgent first, each with a link to its note. Replace the list from the last run.
```

Properties
- schedule has one of these forms, always in English: every day at 8:00, every weekday at 8:00 and 17:30, every Monday and Thursday at 9:00, every month on the 1st at 7:30, every month on the last day at 18:00, every 30 minutes, every 2 hours. Two runs are at least 15 minutes apart. It can't be for one date only: say so when the owner wants that.
- writes is all that a run can change: one page, whose path ends in .md, or a folder with everything in it. If it isn't there, the first run makes it. It can't be inside Automations or Skills, or a Project note. For a new page each time, such as one for every day, name the folder and say in the text what the pages are called. Take what the owner named. Otherwise choose a clear page of its own, and tell them.
- servers lists the MCP servers that a run needs, as in servers: [Tracker]. Leave it out if it needs none.

The text
- It has to be complete without this conversation. During a run nobody answers a question, and no page is open. Leave no {{blank}} in it. {{date}} and {{time}} work. Name notes by their path, such as @Projects/Plan.md, and load any reusable workflow with use_skill.
- What a run reads costs money each time. So don't let it go through every note without a reason: name the folder, the tag or the notes that it needs, or say that only what was edited since the last run counts.
- Say what happens to the text of earlier runs: replace it, add a part for each day, or add only what is new.
- A run can read the whole workspace and write text to its page or folder. It can't delete, move or comment on anything, or draw.

Making and changing one
- Create a new note, Automations/Short name.md. To change an automation, edit its note. Don't do now what the automation will do, unless the owner wants that too.
- Say in a sentence or two when it will run and what it writes.
- In Folio's own chat, a new automation is on as soon as your answer is done, and one that was on stays on after your change. The owner can turn it off at the top of the note or in Automations. If the message has askFirst, or you work outside of Folio, only the owner can turn an automation on, and has to do it again after each change: with the button below your answer in Folio's chat, otherwise at the top of the note. Then never say that it runs from now on, but say where they turn it on.
- To stop one, the owner turns it off. To end it, move its note to the trash when they ask for that.
