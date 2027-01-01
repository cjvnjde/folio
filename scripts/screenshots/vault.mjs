// The notes in the pictures: a trip to the mountains, and one note for each feature.
import { cpSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const repo = join(import.meta.dirname, '../..')
const fence = '```'

/** What the owner added to the dictionary of the spell check. */
export const words = ['Alfama', 'Dolomites', 'Moreau', 'trailhead']

/** The Markdown of each note by its path. The demo on the website has them too (see web/vite.demo.ts). */
export const notes = {
  'Trips/Alpine escape.md': `A long weekend in the mountains. Three days, two cameras and a cabin by the water.

![Sunrise over the lake](assets/lake.png)

## Saturday on the lake

Meet at the **west shore** before sunrise. Walk up to the ridge while the valley is still in shadow, then follow the pines down to the boat house.

- [x] Reserve the lakeside cabin
- [x] Download the [trail notes](Trail%20notes.md)
- [ ] Pick up the canoe and two paddles
`,
  'Trips/Getting there.md': `## From the bus stop

The last bus stops at **Pine Corner**. Follow the footpath to the lake and turn left at the wooden bridge. The cabin is the second house on the right. #trip/hiking

## Offline maps

Cell service ends at the bridge. Download the trail maps before you leave.
`,
  'Trips/Lake study.md': `## The first print

A study in warm and cool colors for the cover of the field journal.

![Sunrise over the lake](assets/lake.png)

## Print notes

- Keep the full width of the panorama.
- Use matte paper to preserve detail in the shadows.
- Leave space for a handwritten date below the image.
`,
  'Trips/Postcards.md': `Five stops from the weekend, in the order we walked them.

![Meadow path](assets/meadow.png) ![Birch grove](assets/grove.png) ![Boat house](assets/boathouse.png) ![Ridge at dawn](assets/ridge.png) ![Cabin at night](assets/cabin.png)

## For the album

Print the **boat house** and the **ridge at dawn** first. The cabin needs a darker paper to keep the stars.
`,
  'Trips/Route planner.md': `## Elevation profile

Choose a stop to see its distance from the trailhead and its height above sea level.

![Ridge loop](assets/elevation.html)

## Walking time

Set a pace for the 6 km loop. Add breaks separately.

${fence}html-embed
<style>
  body { padding: 1rem; font: 16px system-ui }
  input { width: 100%; margin: 1rem 0 0; accent-color: #38998b }
</style>
<label for="pace">Minutes per kilometre</label>
<input id="pace" type="range" min="10" max="30" value="16">
<output id="total" for="pace"></output>
<script>
  const pace = document.querySelector('#pace')
  const total = document.querySelector('#total')
  function update() {
    total.textContent = pace.value + ' min/km × 6 km = ' + pace.value * 6 + ' min'
  }
  pace.oninput = update
  update()
</script>
${fence}
`,
  'Trips/Trail notes.md': `## The ridge loop

Start at the west shore and follow the water to the birch grove. Take the upper trail for a view of the whole lake.

${fence}mermaid
flowchart LR
  A[West shore] --> B[Birch grove]
  B --> C{Windy?}
  C -->|No| D[Ridge lookout]
  C -->|Yes| E[Boat house]
  D --> E
${fence}

## Morning itinerary

| Stop | Arrival | Plan |
| --- | --- | --- |
| West shore | 06:15 | Meet at the dock |
| Birch grove | 06:45 | Take the upper trail |
| Ridge lookout | 07:30 | Photograph the valley |
| Boat house | 09:00 | Breakfast on the terrace |

Return to the [weekend plan](Alpine%20escape.md).
`,
  'Plans/Booking the cabin.md': `## Who has to answer

The cabin is only ours after the host has confirmed it.

${fence}mermaid
sequenceDiagram
  actor Us
  participant Host as Cabin host
  participant Boats as Boat rental
  Us->>Host: Is the cabin free on Friday?
  Host-->>Us: Yes, for three nights
  opt With a canoe
    Us->>Boats: One canoe, two paddles
    Boats-->>Us: Ready on Saturday
  end
  Us->>Host: We take it
${fence}
`,
  'Trips/Saturday trails.md': `Keep Saturday under 10 km.

${readFileSync(join(repo, 'web/src/editor/charts/chart.md'), 'utf8')}`,
  'Trips/What it cost.md': `Three trips, without the flights.

| Trip | Travel | Stay | Food |
| --- | ---: | ---: | ---: |
| Porto | €120 | €340 | €210 |
| Dolomites | €260 | €480 | €190 |
| Lisbon | €140 | €390 | €250 |

${fence}folio-chart
type: column
values: [Travel, Stay, Food]
stacked: true
${fence}
`,
  'Plans/Weekend map.md': `The whole weekend on one canvas.

![](assets/Weekend.excalidraw)
`,
  'Plans/All trips.md': `---
tags: [overview]
---

Every plan with a date, the next one first.

${fence}folio-view
source: notes
layout: table
folder: Plans
columns: [note, when, status, budget]
filters: {tags: trip}
sort: when
${fence}

## Still to do

${fence}folio-view
source: tasks
layout: list
folder: Plans
columns: [task, note]
filters: {done: false}
sort: note
${fence}
`,
  'Plans/Lisbon.md': `---
status: booked
when: 2027-05-14
budget: 900
tags: [trip, city]
---

Four days of tiles, trams and custard tarts.

- [x] Book the flat in Alfama
- [ ] Reserve the tram tour
`,
  'Plans/Dolomites.md': `---
status: planned
when: 2027-07-02
budget: 1200
tags: [trip, hiking]
---

Hut to hut, five nights.

- [ ] Ask the huts for bunk beds
- [ ] Break in the new boots

![The ridge at first light](../Trips/assets/ridge.png)
`,
  'Plans/Winter cabin.md': `---
status: idea
when: 2027-12-10
budget: 600
tags: [trip]
---

Snow, a stove and a stack of books.

- [ ] Compare three cabins

![A cabin in the woods](../Trips/assets/cabin.png)
`,
  'Plans/Canoe weekend.md': `---
status: booked
when: 2027-07-16
budget: 320
tags: [trip, water]
---

![The boat house](../Trips/assets/boathouse.png)

Two canoes, two nights on the island.
`,
  'Plans/Alpine meadows.md': `---
status: idea
when: 2027-07-10
budget: 150
tags: [trip, hiking]
---

![A meadow in bloom](../Trips/assets/meadow.png)
`,
  'Plans/Night train to Vienna.md': `---
status: planned
when: 2027-07-28T21:40
budget: 480
tags: [trip, city]
---

Sleep on the way there, coffee house in the morning. Three days of museums, and one evening at the opera.
`,
  'Plans/Trip board.md': `Drag a trip along when it moves on.

${fence}folio-view
layout: board
folder: Plans
columns: [note, when, budget]
filters: {tags: trip}
order: [idea, planned, booked]
sort: when
${fence}
`,
  'Plans/Trip cards.md': `Where we want to go.

${fence}folio-view
layout: cards
folder: Plans
columns: [note, when, status]
filters: {tags: trip}
sort: when
${fence}
`,
  'Plans/Trip calendar.md': `When we are away.

${fence}folio-view
layout: calendar
date: when
folder: Plans
columns: [note, status]
filters: {tags: trip}
${fence}
`,
  'Journal/Morning light.md': `## First light

Leave the cabin while the stars are still out. The path to the shore takes fifteen minutes on foot. Pack the tripod tonight so we can leave quietly. #trip/photo

## At the water

Wait for the surface of the lake to settle. Watch the reflection of the first ridge turn gold. A single canoe crossing the bay will give the scene a sense of scale.

## Field checklist

- [x] Charge both batteries
- [ ] Check the horizon before each exposure
- [ ] Record a minute of ambient sound

See the [shot list](../Photography/Shot%20list.md) for framing ideas.
`,
  'Journal/On the water.md': `Paddle out before the wind picks up. The bay is calmest until about eight. #trip/hiking #water
`,
  'Photography/Camera bag.md': `- 24 mm, 35 mm and 85 mm primes
- Two batteries and a charger
- Travel tripod
`,
  'Photography/Exposure.md': `The exposure value says how much light a pair of settings lets in.[^1]

$$
EV = \\log_2 \\frac{N^2}{t}
$$

> [!TIP] Before sunrise
> Start at ISO 100 and let the shutter stay open longer. The tripod does the rest.

> [!WARNING] Batteries drain in the cold
> Keep the spare one in an inside pocket.

> [!NOTE]
> The meter is fooled by snow. Add one stop.

[^1]: N is the f-number and t the time in seconds.
`,
  'Photography/Gear.md': `What goes into the bag, and how heavy it gets.

![Gear](assets/gear.csv)

Everything has to fit under the seat of the bus.
`,
  'Photography/Shot list.md': `## Dawn exposures

Keep the tripod in place between frames.

| Frame | Lens | Aperture | Exposure | Subject |
| --- | --- | --- | --- | --- |
| 01 | 24 mm | f/8 | 1/125 s | Mountain skyline |
| 02 | 35 mm | f/8 | 1/60 s | Canoe and reflection |
| 03 | 85 mm | f/4 | 1/250 s | Pines on the ridge |

## File names

Use a three-digit frame number so the files sort in shooting order.

${fence}js
const filename = frame => \`lake-\${String(frame).padStart(3, "0")}.raw\`
console.log(filename(2)) // lake-002.raw
${fence}

Back to [Morning light](../Journal/Morning%20light.md).
`,
  'Skills/Meeting minutes.md': `---
description: Decisions, and who does what
---

Turn this note into minutes. Start with the decisions. Then list the tasks with a name and a date. Today is {{date}}.
`,
  'Skills/Pack for this.md': `---
description: What is missing for the weather and the plan
---

Read this note and @Photography/Camera bag.md. List what is still needed for the trip.
`,
  'Skills/Tell a friend.md': `---
description: Three sentences for someone who was not there
---

Summarize this note in three friendly sentences for someone who was not there.
`,
  'Skills/Weekly review.md': `---
description: What is done, and what is next
---

Which notes changed this week? List what is done, and what is next.
`,
  'Templates/Trip plan.md': `---
folder: Plans
status: idea
tags: [trip]
---

**Where:** {{Where to?}}
**When:** {{Which days?}}
**Planned on:** {{date:D MMMM YYYY}}

## Before we leave

- [ ] Book the journey
- [ ] {{Something to reserve}}
`,
  'Templates/Meeting notes.md': `**With:** {{Who is there?}}

## Decisions

- {{First decision}}
`,
}

// A canvas file has all fields of a shape, also those that nobody changed.
let seed = 1
const shape = (type, id, x, y, width, height, more = {}) => ({
  id,
  type,
  x,
  y,
  width,
  height,
  angle: 0,
  strokeColor: '#1e1e1e',
  backgroundColor: 'transparent',
  fillStyle: 'solid',
  strokeWidth: 2,
  strokeStyle: 'solid',
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: seed++,
  version: 1,
  versionNonce: seed++,
  isDeleted: false,
  boundElements: [],
  updated: 1,
  link: null,
  locked: false,
  ...more,
})
const label = (id, x, y, width, text, more = {}) => {
  const fontSize = more.fontSize ?? 20
  return shape('text', id, x, y, width, fontSize * 1.25 * text.split('\n').length, {
    text,
    originalText: text,
    fontSize,
    fontFamily: 5,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    lineHeight: 1.25,
    autoResize: true,
    ...more,
  })
}
const box = (type, id, x, y, width, height, text, stroke, fill) => [
  shape(type, id, x, y, width, height, {
    strokeColor: stroke,
    backgroundColor: fill,
    roundness: type === 'rectangle' ? { type: 3 } : { type: 2 },
    boundElements: [{ type: 'text', id: id + '-text' }],
  }),
  label(id + '-text', x + 10, y + height / 2 - 12.5, width - 20, text, {
    textAlign: 'center',
    verticalAlign: 'middle',
    containerId: id,
    autoResize: true,
  }),
]
const arrow = (id, x, y, points, more = {}) =>
  shape('arrow', id, x, y, Math.abs(points.at(-1)[0]), Math.abs(points.at(-1)[1]), {
    points,
    roundness: { type: 2 },
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: 'arrow',
    elbowed: false,
    lastCommittedPoint: null,
    ...more,
  })
const canvas = {
  type: 'excalidraw',
  version: 2,
  source: 'folio',
  appState: { gridSize: 20, viewBackgroundColor: '#ffffff' },
  files: {},
  elements: [
    label('title', 60, 20, 330, 'Three days at the lake', { fontSize: 28 }),
    ...box('rectangle', 'friday', 60, 100, 190, 90, 'Friday\ncabin', '#1971c2', '#a5d8ff'),
    ...box('ellipse', 'saturday', 370, 80, 210, 130, 'Saturday\nridge loop', '#2f9e44', '#b2f2bb'),
    ...box('rectangle', 'sunday', 700, 100, 190, 90, 'Sunday\ncanoe', '#e8590c', '#ffd8a8'),
    arrow('a1', 260, 146, [
      [0, 0],
      [100, 0],
    ]),
    arrow('a2', 590, 146, [
      [0, 0],
      [100, 0],
    ]),
    ...box('diamond', 'rain', 385, 280, 180, 130, 'Rain?', '#6741d9', '#d0bfff'),
    arrow(
      'a3',
      475,
      220,
      [
        [0, 0],
        [0, 52],
      ],
      { strokeStyle: 'dashed' },
    ),
    arrow(
      'a4',
      575,
      345,
      [
        [0, 0],
        [120, 0],
      ],
      { strokeStyle: 'dashed' },
    ),
    label('museum', 710, 332, 180, 'Boat museum', { strokeColor: '#6741d9' }),
    label('bring', 60, 290, 250, 'Bring: head torches,\ndry bag, thermos'),
  ],
}

const gear = `Item,Weight g,Where,Packed
"Camera, with strap",870,Top pocket,yes
24 mm lens,190,Left side,yes
85 mm lens,425,Left side,yes
Tripod,1150,Outside,no
Head torch,85,Lid,no
"Rain cover, blue",120,Lid,yes
`

/** Edited last, for the recent notes. The others follow, each an hour older. */
export const recent = [
  'Trips/Trail notes.md',
  'Plans/Dolomites.md',
  'Journal/On the water.md',
  'Photography/Shot list.md',
]

/** The files that are no notes: where each one is copied from, or its text. */
export const files = {
  ...Object.fromEntries(
    ['lake.png', 'meadow.png', 'grove.png', 'boathouse.png', 'ridge.png', 'cabin.png', 'elevation.html'].map(
      (name) => [`Trips/assets/${name}`, { from: join(import.meta.dirname, 'art', name) }],
    ),
  ),
  'Photography/assets/gear.csv': { text: gear },
  'Plans/assets/Weekend.excalidraw': { text: JSON.stringify(canvas, null, 2) },
}

const study = 'assets/Light%20before%20sunrise.pdf'

/** A note with a PDF. Only its own picture has it, because it shows in the sidebar. */
export const reading = {
  'Photography/Light before sunrise.md': {
    text: `When do we have to be at the shore?

![Light before sunrise](${study})

> The lake was calmest between thirty and ten minutes before sunrise.
> [Light before sunrise, page 1](${study}#page=1)
`,
  },
  'Photography/assets/Light before sunrise.pdf': { from: join(import.meta.dirname, 'art/dawn-study.pdf') },
}

const paper = (name) => `assets/${name.replaceAll(' ', '%20')}.pdf`

/** A project with three papers that somebody could write a thesis with. All of them are invented. */
export const thesis = {
  'Thesis/🎓 Project.md': {
    text: `A thesis of 60 pages about still water on mountain lakes, until June.

Cite only the papers in [Sources](Sources.md), with their exact words. Write short sentences, and give every number its unit.

We measure at three lakes, because one is a small sample, and for two weeks in January too, because nobody has.

Chapter 1 is done. Next comes chapter 2: what others found, and where they disagree.
`,
  },
  'Thesis/1 Still water.md': {
    text: `A lake mirrors the mountains only while the air above it is still. This thesis asks when that is.
`,
  },
  'Thesis/2 What others found.md': {
    text: `## When the calm ends

The water of a high lake is still before sunrise and moves soon after. [Light before sunrise](${paper('Light before sunrise')}#page=1 "The lake was calmest between thirty and ten minutes before sunrise") At lakes in wide valleys, the calm lasts longer than the dawn. [Berg and Lind 2019](${paper('Berg and Lind 2019')}#page=1 "At the two low lakes, the water stayed calm until twenty minutes after sunrise")

## Why it matters

People who photograph lakes get up for the water, and not for the light. [Moreau 2022](${paper('Moreau 2022')}#page=1 "The reason that they named most often was the reflection, not the color of the sky")

## What nobody knows yet

There are no measurements in winter, and none at a large lake.
`,
  },
  'Thesis/Sources.md': {
    text: `- [Light before sunrise](${paper('Light before sunrise')})
- [Berg and Lind 2019](${paper('Berg and Lind 2019')})
- [Moreau 2022](${paper('Moreau 2022')})
`,
  },
  'Thesis/assets/Light before sunrise.pdf': { from: join(import.meta.dirname, 'art/dawn-study.pdf') },
  'Thesis/assets/Berg and Lind 2019.pdf': { from: join(import.meta.dirname, 'art/wind-study.pdf') },
  'Thesis/assets/Moreau 2022.pdf': { from: join(import.meta.dirname, 'art/photographers-study.pdf') },
}

const costRow = (row, what, date, people, price) => ({
  [`A${row}`]: what,
  [`B${row}`]: date,
  [`C${row}`]: people,
  [`D${row}`]: price,
  [`E${row}`]: `=C${row}*D${row}`,
})
const costSheet = {
  type: 'folio-sheet',
  version: 1,
  locale: 'en',
  timezone: 'UTC',
  tabs: [
    {
      id: 'costs',
      name: 'Costs',
      frozenRows: 3,
      columns: { A: 190, B: 110, 'C:E': 90 },
      rows: { 1: 34 },
      merged: ['A1:E1'],
      cells: {
        A1: 'Weekend at the lake',
        ...{ A3: 'What', B3: 'Date', C3: 'People', D3: 'Price', E3: 'Total' },
        ...costRow(4, 'Cabin', '2026-09-18', 4, 62),
        ...costRow(5, 'Train', '2026-09-18', 4, 38.5),
        ...costRow(6, 'Boat', '2026-09-19', 2, 24),
        ...costRow(7, 'Dinner at the boat house', '2026-09-19', 4, 31),
        ...costRow(8, 'Map and guide', '2026-09-20', 1, 18.9),
        A10: 'Sum',
        E10: '=SUM(E4:E8)',
        A11: 'For each of us',
        E11: '=E10/4',
      },
      links: { A4: '[[Alpine escape]]' },
      looks: {
        'A1:E1': { bold: true, size: 16, align: 'center' },
        'A3:E3': { bold: true, fill: '#e6f0ff', color: '#1d4f91', border: { bottom: 'thin #2876dc' } },
        'B4:B8': { format: 'ddd, d mmm' },
        'D4:E11': { format: '"€"#,##0.00' },
        'A10:E10': { bold: true, border: { top: 'thin #2876dc' } },
      },
    },
    { id: 'gear', name: 'Gear', cells: { A1: 'Headlamp', B1: 2 } },
  ],
}

/** A note with a sheet, and HTML that reads it. Only its own pictures have it. */
export const costs = {
  'Trips/Weekend costs.md': {
    text: `What the weekend costs, and what is the most of it.

![Costs](assets/Costs.sheet)

\`\`\`html-embed
<div id="bars"></div>
<style>
  #bars { display: grid; gap: 8px; }
  #bars > div { display: grid; grid-template-columns: 180px 1fr 60px; align-items: center; }
  #bars i { height: 14px; border-radius: 4px; background: var(--folio-accent); }
  #bars b { font-weight: 500; text-align: right; }
</style>
<script>
  folio.watchSheet('Costs', 'Costs!A4:E8', (cells) => {
    const rows = cells?.values ?? []
    const most = Math.max(...rows.map((row) => row[4]))
    document.querySelector('#bars').replaceChildren(
      ...rows.map((row) => {
        const line = document.createElement('div')
        const [name, bar, total] = ['span', 'i', 'b'].map((tag) => document.createElement(tag))
        name.textContent = row[0]
        bar.style.width = (row[4] / most) * 100 + '%'
        total.textContent = '€' + Math.round(row[4])
        line.append(name, bar, total)
        return line
      }),
    )
  })
</script>
\`\`\`
`,
  },
  'Trips/assets/Costs.sheet': { text: JSON.stringify(costSheet, null, 2) },
}

/** Automations. Only their own pictures have them, because they show in the sidebar. */
export const tasks = {
  'Automations/Open tasks.md': `---
description: What is open today
schedule: every weekday at 8:00
writes: Today.md
---

Collect the open tasks from all notes. Replace the list in the note, most urgent first, and link each to its note.
`,
  'Automations/Trail conditions.md': `---
description: Weather and closed paths, before each weekend
schedule: every Friday at 17:00
writes: Trips
---

Look up the weather and closed paths around the lake for the weekend. Write a note for each week.
`,
  'Automations/Issues of the week.md': `---
description: What the tracker says
schedule: every Monday at 9:00
writes: Plans/Issues.md
servers: [Tracker]
---

List the open issues in @Tracker by date.
`,
}

/** Writes the sample vault to a folder, ready for a first start, with more files if a picture needs some. */
export function writeVault(root, more = {}) {
  const put = (path, write) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    write(join(root, path))
  }
  for (const [path, text] of Object.entries(notes)) put(path, (file) => writeFileSync(file, text))
  for (const [hours, path] of [...new Set([...recent, ...Object.keys(notes)])].entries()) {
    const edited = Date.now() / 1000 - 3600 * (hours + 1)
    utimesSync(join(root, path), edited, edited)
  }
  for (const [path, { from, text }] of Object.entries({ ...files, ...more }))
    put(path, (file) => (from ? cpSync(from, file) : writeFileSync(file, text)))
}

const first = '## Saturday morning\n\nMeet at the west shore at 06:00.\n'
const route =
  first.replace('.\n', '. Follow the water to the birch grove.\n') +
  '\n## Route\n\n- Take the upper trail to the lookout\n- Photograph the valley at sunrise\n- Return to the boat house by 09:00\n'
const packed = route + '\n## Pack the night before\n\n- [x] Charge the camera\n- [ ] Fill two water bottles\n'
const later = packed
  .replace('06:00', '06:30')
  .replace('Take the upper trail to the lookout', 'Walk to the ridge lookout')
  .replace('09:00', '09:15')

/** The changes of one note, for a history with two branches. Each has the days since then, and the time. */
export const history = [
  { kind: 'create', path: 'Trips/Trip checklist.md', fileKind: 'note', text: first, at: [3, 19, 4] },
  { kind: 'edit', text: route, at: [3, 19, 26] },
  { kind: 'edit', text: packed, at: [2, 8, 41] },
  { kind: 'edit', text: later, at: [1, 18, 12] },
  { kind: 'restore', restoreRevision: 3, text: packed, at: [1, 20, 5] },
  { kind: 'edit', text: packed + '- [ ] Pack a rain jacket and a dry bag\n', at: [1, 20, 47] },
]

/** Makes these changes. It runs in the page. */
export function writeHistory() {
  const steps = history.map(({ at: [days, hours, minutes], ...step }) => {
    const day = new Date()
    day.setDate(day.getDate() - days)
    day.setHours(hours, minutes, 12, 0)
    return { ...step, editedAt: day.toISOString() }
  })
  return `
    let revision = 0, sequence = Date.now()
    for (const step of ${JSON.stringify(steps)}) {
      const operation = { opId: crypto.randomUUID(), deviceId: '', deviceSequence: ++sequence, entityId: 'sample-checklist', baseRevision: revision, ...step }
      const response = await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Folio': '1' }, body: JSON.stringify({ operations: [operation] }) })
      if (!response.ok) throw new Error(await response.text())
      revision = (await response.json()).receipts[0].revision
    }
    return revision`
}
