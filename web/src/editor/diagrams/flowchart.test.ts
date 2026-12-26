import { prepare } from 'mermaid'
import { expect, it } from 'vitest'
import { OnlyCode } from './diagramCode'
import { isFlowchart } from './diagramKind'
import { changed, Flowchart, linkOf, shapes, type Edit, type Parsed, type Shape } from './flowchart'

async function read(text: string) {
  const { parse } = await prepare(text)
  return new Flowchart(text, structuredClone(parse) as unknown as Parsed)
}
/** The code after a change, which has to do what it says and nothing else. */
async function after(text: string, change: (flow: Flowchart) => Edit) {
  const flow = await read(text)
  const edit = change(flow)
  const result = changed(flow, edit)
  expect(edit.fits(await read(result)), result).toBe(true)
  return result
}

const repair = `flowchart LR
  %% how it goes
  A[New request] --> B{Urgent?}
  B -->|Yes| C[Call back]
  B -->|No| D[Add to the list]; C --> E((Done))
  D --> E
  classDef hot fill:#fdd
  class B,C hot
  style D stroke:#f00
  linkStyle 0,3 stroke:red
  linkStyle 4 stroke:blue`
const windows = repair.replaceAll('\n', '\r\n')
const shared = `graph TD
  A & B --> C & D --> E:::x
  subgraph g [Group]
    A
    F[x] -- some text --> A
  end`

it('reads what is in a flowchart', async () => {
  const flow = await read(repair)
  expect(flow.direction).toBe('LR')
  expect([...flow.boxes.values()].map(({ label, shape }) => `${label} ${shape}`)).toEqual([
    'New request square',
    'Urgent? diamond',
    'Call back square',
    'Add to the list square',
    'Done circle',
  ])
  expect(flow.arrow('L_B_C_0')).toMatchObject({ from: 'B', to: 'C', label: 'Yes', line: 'normal' })
  expect((await read(shared)).inside('g')).toEqual(['A', 'F'])
})

it.each<[string, (flow: Flowchart) => Edit, (text: string) => string]>([
  ['a text', (f) => f.rename('C', 'Call them'), (t) => t.replace('Call back', 'Call them')],
  [
    'a text with brackets',
    (f) => f.rename('C', 'Call [now]'),
    (t) => t.replace('[Call back]', '["Call [now]"]'),
  ],
  [
    'a text with signs and lines',
    (f) => f.rename('A', 'Say "hi" & <b>\nnext #1'),
    (t) => t.replace('New request', '"Say #quot;hi#quot; #amp; #lt;b#gt;<br>next #35;1"'),
  ],
  ['a shape', (f) => f.reshape('B', 'hexagon'), (t) => t.replace('{Urgent?}', '{{Urgent?}}')],
  ['the direction', (f) => f.arrange('TB'), (t) => t.replace('LR', 'TB')],
  ['a label', (f) => f.restyle('L_B_C_0', { label: 'Now' }), (t) => t.replace('Yes', 'Now')],
  ['no label', (f) => f.restyle('L_B_C_0', { label: '' }), (t) => t.replace('-->|Yes|', '-->')],
  ['a line', (f) => f.restyle('L_B_C_0', { line: 'dotted' }), (t) => t.replace('-->|Yes|', '-.->|Yes|')],
  ['both ends', (f) => f.restyle('L_A_B_0', { both: true }), (t) => t.replace('] --> B', '] <--> B')],
  ['an arrow back', (f) => f.connect('E', 'A'), (t) => t.replace('  D --> E', '  D --> E\n  E --> A')],
  [
    'a new box',
    (f) => f.grow('A', 'square', 'New box'),
    (t) =>
      t
        .replace('B{Urgent?}', 'B{Urgent?}\n  A --> F[New box]')
        .replace('0,3', '0,4')
        .replace('linkStyle 4', 'linkStyle 5'),
  ],
  [
    'a box on its own',
    (f) => f.grow(undefined, 'circle', 'New'),
    (t) => t.replace('  D --> E', '  D --> E\n  F((New))'),
  ],
  [
    'another start',
    (f) => f.redirect('L_B_C_0', { from: 'A' }),
    (t) => t.replace('B -->|Yes| C[Call back]', 'A -->|Yes| C\n  C[Call back]'),
  ],
  [
    'one arrow less',
    (f) => f.removeArrow('L_A_B_0'),
    (t) =>
      t
        .replace('A[New request] --> B{Urgent?}', 'A[New request]\n  B{Urgent?}')
        .replace('0,3', '2')
        .replace('linkStyle 4', 'linkStyle 3'),
  ],
  [
    'one box less',
    (f) => f.removeBox('C'),
    (t) =>
      t
        .replace('  B -->|Yes| C[Call back]\n', '')
        .replace('; C --> E((Done))', '; E((Done))')
        .replace('B,C', 'B')
        .replace('0,3', '0')
        .replace('linkStyle 4', 'linkStyle 2'),
  ],
  [
    'one box with a style less',
    (f) => f.removeBox('D'),
    (t) =>
      t
        .replace('B -->|No| D[Add to the list]; ', '')
        .replace('  D --> E\n', '')
        .replace('  style D stroke:#f00\n', '')
        .replace('0,3', '0,2')
        .replace('\n  linkStyle 4 stroke:blue', ''),
  ],
])('changes only what it is about: %s', async (_, change, wanted) => {
  expect(await after(repair, change)).toBe(wanted(repair))
  expect(await after(windows, change)).toBe(wanted(repair).replaceAll('\n', '\r\n'))
})

it.each<[string, (flow: Flowchart) => Edit, (text: string) => string]>([
  [
    'removes one',
    (f) => f.removeArrow('L_A_C_0'),
    (t) => t.replace('A & B --> C & D --> E:::x', 'A --> D\n  B --> C\n  B --> D\n  C & D --> E:::x'),
  ],
  [
    'draws one thicker',
    (f) => f.restyle('L_B_D_0', { line: 'thick' }),
    (t) =>
      t.replace('A & B --> C & D --> E:::x', 'A --> C\n  A --> D\n  B --> C\n  B ==> D\n  C & D --> E:::x'),
  ],
  ['removes a box', (f) => f.removeBox('C'), (t) => t.replace('C & D', 'D')],
  [
    'adds a box to the group',
    (f) => f.grow('F', 'square', 'New box'),
    (t) => t.replace('--> A\n', '--> A\n    F --> G[New box]\n'),
  ],
  [
    'keeps a text between dashes',
    (f) => f.restyle('L_F_A_0', { line: 'dotted' }),
    (t) => t.replace('-- some text -->', '-.->|some text|'),
  ],
  [
    'keeps the boxes in their groups',
    (f) => f.redirect('L_F_A_0', { to: 'E' }),
    (t) => t.replace(' -- some text --> A\n  end', '\n  end\n  F -- some text --> E'),
  ],
  ['connects a box in a group with one outside', (f) => f.connect('F', 'B'), (t) => `${t}\n  F --> B`],
])('handles arrows that share a line, and groups: %s', async (_, change, wanted) => {
  expect(await after(shared, change)).toBe(wanted(shared))
})

it('writes where boxes are, and forgets it when they are arranged', async () => {
  const places = new Map([
    ['A', { x: 10.4, y: -20 }],
    ['B', { x: 200, y: 5 }],
  ])
  const placed = `${repair}\n  A@{ x: 10, y: -20 }\n  B@{ x: 200, y: 5 }`
  expect((await read(repair)).free).toBe(false)
  expect(await after(repair, (f) => f.place(places))).toBe(placed)
  expect(await after(windows, (f) => f.place(places))).toBe(placed.replaceAll('\n', '\r\n'))
  expect(await after(`${repair}\n`, (f) => f.place(places))).toBe(`${placed}\n`)

  const flow = await read(placed)
  expect(flow.free).toBe(true)
  expect(flow.placeOf('B')).toMatchObject({ x: 200, y: 5 })
  const move = new Map([
    ['A', { x: 1, y: 2 }],
    ['C', { x: 3, y: 4 }],
  ])
  expect(await after(placed, (f) => f.place(move))).toBe(
    `${placed.replace('x: 10, y: -20', 'x: 1, y: 2')}\n  C@{ x: 3, y: 4 }`,
  )
  expect(await after(placed, (f) => f.arrange('LR'))).toBe(repair)
  expect(await after(placed, (f) => f.arrange('TB'))).toBe(repair.replace('LR', 'TB'))
  expect(await after(placed, (f) => f.removeBox('A'))).not.toContain('A@')
  expect(await after(placed, (f) => f.rename('A', 'Hello'))).toBe(placed.replace('New request', 'Hello'))
})

it('names and shapes a box that only its style names', async () => {
  const text = 'flowchart LR\n  style A stroke:#f00'
  expect(await after(text, (f) => f.rename('A', 'Start'))).toBe(
    'flowchart LR\n  A[Start]\n  style A stroke:#f00',
  )
  expect(await after(text, (f) => f.reshape('A', 'circle'))).toBe(
    'flowchart LR\n  A((A))\n  style A stroke:#f00',
  )
})

it('starts from an empty flowchart', async () => {
  expect(await after('flowchart', (f) => f.grow(undefined, 'square', 'New box'))).toBe(
    'flowchart\n  A[New box]',
  )
  expect(await after('flowchart', (f) => f.arrange('LR'))).toBe('flowchart LR')
})

it('keeps a sign apart from the names beside it', async () => {
  const text = 'flowchart LR\n  A<-->oB'
  expect(await after(text, (f) => f.restyle('L_A_oB_0', { head: 'cross' }))).toContain('A x--xoB')
  expect(await after(text, (f) => f.restyle('L_A_oB_0', { head: 'open', both: false }))).toContain('A--- oB')
  expect(await after(text, (f) => f.restyle('L_A_oB_0', { line: 'dotted' }))).toContain('A<-.->oB')
})

it('does not name a box like an arrow', async () => {
  const text = 'flowchart LR\n  B A@--> C\n  A@{ animate: true }'
  expect(await after(text, (f) => f.grow('C', 'round', 'x'))).toContain('C --> D(x)')
  expect(await after(text, (f) => f.removeArrow('A'))).toBe('flowchart LR\n  B\n  C')
})

it('writes every kind of arrow so that it is read back', async () => {
  const label = 'a "b" | c'
  for (const line of ['normal', 'thick', 'dotted'] as const)
    for (const head of ['open', 'point', 'circle', 'cross'] as const)
      for (const both of head === 'open' ? [false] : [false, true])
        for (const length of [1, 2, 3]) {
          const wanted = { line, head, both, length, label }
          const { arrows } = await read(`flowchart LR\n A ${linkOf(wanted)} B`)
          expect(arrows).toMatchObject([wanted])
        }
})

it.each([
  'end',
  'a [b] (c) {d}',
  '"',
  '#quot;',
  '&amp;',
  '<br>',
  'a\nb',
  '`md`',
  'x|y',
  '100 %',
  'über & Söhne',
  '😀 yes',
  '-- no',
  '1. one',
  'a\\',
  '%% no',
  ';',
  '//',
  'www.x.y',
  '$$x$$',
  '**b**',
  '/a/',
  "it's",
])('writes the text %j so that it is read back', async (text) => {
  for (const shape of Object.keys(shapes) as Shape[]) {
    const renamed = await after('flowchart LR\n  A --> B', (f) => f.rename('A', text))
    const { boxes } = await read(await after(renamed, (f) => f.reshape('A', shape)))
    expect(boxes.get('A')).toEqual({ id: 'A', label: text, shape })
  }
  const labelled = await after('flowchart LR\n  A --> B', (f) => f.restyle('L_A_B_0', { label: text }))
  expect((await read(labelled)).arrows[0].label).toBe(text)
})

it('leaves flowcharts that it does not know well to their code', async () => {
  await expect(read('flowchart LR\n  A@{ shape: cloud, label: "x" } --> B')).rejects.toThrow(OnlyCode)
  await expect(read('flowchart LR\n  A[x --> B')).rejects.toThrow('Unclosed node label')
})

it('notices when a change would do something else', async () => {
  const flow = await read(repair)
  const other = await read(repair.replace('stroke:#f00', 'stroke:#0f0'))
  expect(flow.rename('A', 'Hello').fits(await read(repair.replace('New request', 'Hi')))).toBe(false)
  expect(flow.arrange('LR').fits(other)).toBe(false)
})

it('knows a flowchart from other diagrams', () => {
  expect(isFlowchart('flowchart LR\n  A --> B')).toBe(true)
  expect(isFlowchart('---\ntitle: Hello\n---\n%% note\n\ngraph TD; A')).toBe(true)
  expect(isFlowchart('sequenceDiagram\n  A->>B: Hi')).toBe(false)
  expect(isFlowchart('')).toBe(false)
})

const teams = `flowchart LR
  subgraph team [The team]
    direction TB
    X[Write] --> Y[Review]
    subgraph lead
      L[Plan]
    end
  end
  Y --> Z[(Archive)]
  A[New] -->|now| X
  L -.-> X & Y
  linkStyle 0 stroke:red
  style team fill:#eee`

it.each<[string, string, (flow: Flowchart) => Edit, string]>([
  [
    'a group around boxes',
    repair,
    (f) => f.wrap(['B', 'C'], 'Group'),
    repair.replace('\n  classDef', '\n  subgraph group1 [Group]\n    B\n    C\n  end\n  classDef'),
  ],
  [
    'a group inside of a group',
    teams,
    (f) => f.wrap(['X'], 'Say "hi"'),
    teams.replace(
      'L[Plan]\n    end',
      'L[Plan]\n    end\n    subgraph group1 ["Say #quot;hi#quot;"]\n      X\n    end',
    ),
  ],
  [
    'a group around boxes of two groups',
    teams,
    (f) => f.wrap(['L', 'Z'], 'Group'),
    teams
      .replace('    subgraph lead\n      L[Plan]\n    end', '    subgraph lead\n    end')
      .replace('L -.-> X & Y', 'L -.-> X & Y\n  subgraph group1 [Group]\n    L[Plan]\n    Z\n  end'),
  ],
  [
    'a box that comes into a group',
    teams,
    (f) => f.regroup(new Map([['A', 'team']])),
    teams.replace('L[Plan]\n    end', 'L[Plan]\n    end\n    A'),
  ],
  [
    'a box that leaves its group',
    teams,
    (f) => f.regroup(new Map([['X', '']])),
    teams
      .replace('X[Write] --> Y[Review]', 'Y[Review]')
      .replace('L -.-> X & Y', 'L -.-> X & Y\n  X[Write] --> Y')
      .replace('linkStyle 0', 'linkStyle 4'),
  ],
  [
    'a box that goes into the group around its own',
    teams,
    (f) => f.regroup(new Map([['L', 'team']])),
    teams.replace('L[Plan]\n    end', 'end\n    L[Plan]').replace('      end', '    end'),
  ],
  [
    'the title of a group',
    teams,
    (f) => f.retitle('team', 'Our [team]'),
    teams.replace('[The team]', '["Our [team]"]'),
  ],
  [
    'the title of a group that has a name',
    teams,
    (f) => f.retitle('lead', 'The lead'),
    teams.replace('subgraph lead', 'subgraph lead [The lead]'),
  ],
  [
    'no group',
    teams,
    (f) => f.ungroup('team'),
    `flowchart LR
  X[Write] --> Y[Review]
  subgraph lead
    L[Plan]
  end
  Y --> Z[(Archive)]
  A[New] -->|now| X
  L -.-> X & Y
  linkStyle 0 stroke:red`,
  ],
  [
    'no group in a group',
    teams,
    (f) => f.ungroup('lead'),
    teams.replace('    subgraph lead\n      L[Plan]\n    end', '    L[Plan]'),
  ],
  [
    'a new group with a box',
    teams,
    (f) => f.growGroup('Group', 'square', 'New'),
    teams.replace('X & Y\n', 'X & Y\n  subgraph group1 [Group]\n    B[New]\n  end\n'),
  ],
  [
    'a new box in a group',
    teams,
    (f) => f.grow(undefined, 'diamond', 'New', 'lead'),
    teams.replace('L[Plan]', 'L[Plan]\n      B{New}'),
  ],
  [
    'a new box in another group than the one before it',
    teams,
    (f) => f.grow('A', 'square', 'New', 'lead'),
    teams
      .replace('L[Plan]', 'L[Plan]\n      B[New]')
      .replace('A[New] -->|now| X', 'A[New] -->|now| X\n  A --> B'),
  ],
  [
    'a new box outside of the group of the one before it',
    teams,
    (f) => f.grow('X', 'square', 'New', ''),
    teams.replace('X & Y\n', 'X & Y\n  X --> B[New]\n'),
  ],
])('writes %s', async (_, before, change, expected) => {
  expect(await after(before, change)).toBe(expected)
  expect(await after(before.replaceAll('\n', '\r\n'), change)).toBe(expected.replaceAll('\n', '\r\n'))
})

it('takes the arrows of a group away with it', async () => {
  const code = 'flowchart LR\n  subgraph one\n    A\n  end\n  one --> B --> C'
  expect(await after(code, (f) => f.ungroup('one'))).toBe('flowchart LR\n  A\n  B --> C')
})

it('changes groups that have only a title', async () => {
  const code = 'flowchart LR\n  subgraph The first\n    A\n  end\n  subgraph "The second"\n    B\n  end'
  expect(await after(code, (f) => f.retitle('subGraph0', 'One'))).toBe(
    code.replace('The first', 'group1 [One]'),
  )
  expect(await after(code, (f) => f.ungroup('subGraph0'))).toBe(
    'flowchart LR\n  A\n  subgraph "The second"\n    B\n  end',
  )
})
