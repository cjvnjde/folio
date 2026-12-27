import { prepare } from 'mermaid'
import { expect, it } from 'vitest'
import { OnlyCode } from './diagramCode'
import { isSequence } from './diagramKind'
import {
  frames,
  messageLine,
  Sequence,
  withoutBar,
  type Border,
  type Change,
  type ParsedSequence,
} from './sequence'

async function read(change: string | Change): Promise<Sequence> {
  let now = typeof change === 'string' ? { text: change, focus: -1 } : change
  for (let tries = 0; ; tries++)
    try {
      const { parse } = await prepare(now.text)
      return new Sequence(now.text, structuredClone(parse) as unknown as ParsedSequence, now.focus)
    } catch (error) {
      const { line, message } = error as { line?: number; message: string }
      if (tries > 20 || !line || !/is not active here/.test(message)) throw error
      now = withoutBar(now, line - 1)
    }
}

const chart = `sequenceDiagram
  %% who takes part
  participant A as Ann
  actor B as Bob
  participant S
  A->>+S: Hello<br>there
  S-->>-A: Hi
  Note over A,B: thinks
  loop Every day
    B-->>A: Morning
    alt good
      A->>A: self
    else bad
      A-)B: async
    end
  end
  A->>B: last`
const team = `sequenceDiagram
  participant A
  box Blue Team
    participant B
    participant C
  end
  participant D
  A->>B: x
  B->>C: y
  C->>D: z`
const short = 'sequenceDiagram\n  A->>B: x\n  loop Day\n    B->>A: y\n  end\n'

/** The code with these words in place of others, each of which it has to have. */
function swap(text: string, ...pairs: [from: string, to: string][]) {
  for (const [from, to] of pairs) {
    expect(text).toContain(from)
    text = text.replace(from, () => to)
  }
  return text
}
const border = (seq: Sequence, id: string) => seq.get(id) as Border

it('knows a sequence diagram', () => {
  expect(isSequence(chart)).toBe(true)
  expect(isSequence('%% note\n---\ntitle: x\n---\nflowchart LR')).toBe(false)
})

it('reads what is in a diagram, from top to bottom', async () => {
  const seq = await read(chart)
  expect(seq.people).toEqual([
    { id: 'A', label: 'Ann', kind: 'box' },
    { id: 'B', label: 'Bob', kind: 'actor' },
    { id: 'S', label: 'S', kind: 'box' },
  ])
  expect(seq.tokens.map(({ type, id }) => `${type} ${id}`)).toEqual([
    'message m:A>S',
    'message m:S>A',
    'note note:1',
    'open f:loop#1',
    'message m:B>A',
    'open f:alt#1',
    'message m:A>A',
    'section st:1',
    'message m:A>B',
    'close f:alt#1',
    'close f:loop#1',
    'message m:A>B#2',
  ])
  expect(seq.get('m:A>S')).toMatchObject({ text: 'Hello\nthere', mark: '+', stroke: 'solid', end: 'arrow' })
  expect(seq.get('m:A>B')).toMatchObject({ frame: 'f:alt#1', part: 'st:1', end: 'async' })
})

it('changes the text of a message, and keeps what stands around it', async () => {
  const seq = await read(chart)
  const { text } = seq.setMessage('m:A>S', { text: 'Hey; #1\nyou' })
  expect(text).toBe(swap(chart, ['Hello<br>there', 'Hey#59; #35;1<br>you']))
  const without = seq.setMessage('m:S>A', { text: '' }).text
  expect(without).toBe(swap(chart, [' Hi\n', '\n']))
  expect((await read(without)).setMessage('m:S>A', { text: 'Hi' }).text).toBe(chart)
  const silent = seq.setNote('note:1', { text: '' }).text
  expect(silent).toBe(swap(chart, [' thinks\n', '\n']))
  expect((await read(silent)).get('note:1')).toMatchObject({ text: '' })
  const odd = await read('sequenceDiagram\n  A ->>+ B:wrap: old one; %% why')
  expect(odd.setMessage('m:A>B', { text: 'new' }).text).toBe('sequenceDiagram\n  A ->>+ B:wrap: new; %% why')
})

it.each([
  'a; #1 & <b>\nyou',
  'wrap: it',
  '50 %% off',
  'end',
  'a: b: c',
  '"q" {x} [y] |z| (a)',
  '&lt; #35;',
  'You & co, A&B; &#38; & #amp;',
  '😀 é',
])('reads the text %j back as it was typed', async (text) => {
  const seq = await read(chart)
  expect((await read(seq.setMessage('m:A>S', { text }))).get('m:A>S')).toMatchObject({ text })
  expect((await read(seq.setNote('note:1', { text }))).get('note:1')).toMatchObject({ text })
  expect((await read(seq.setTitle('f:loop#1', text))).get('f:loop#1')).toMatchObject({ text })
  expect((await read(seq.setTitle('st:1', text))).get('st:1')).toMatchObject({ text })
  for (const id of ['A', 'S'])
    expect((await read(seq.setPerson(id, { label: text }))).person(id)?.label).toBe(text)
})

it('changes the ends and the line of a message', async () => {
  const seq = await read(chart)
  const wanted = { to: 'B', stroke: 'dotted', end: 'cross' } as const
  expect(seq.setMessage('m:A>S', wanted).text).toBe(swap(chart, ['A->>+S', 'A--x+B']))
  // An arrow that the editor doesn't offer stays as it is, until it gets another one.
  const other = await read('sequenceDiagram\n  A-|\\+B: x\n  B-->>-A: y')
  expect(other.toggleBar('m:A>B').text).toBe('sequenceDiagram\n  A-|\\B: x\n  B-->>A: y')
  expect(other.setMessage('m:A>B', { end: 'arrow' }).text).toContain('A->>+B: x')
})

it('moves messages, notes and frames', async () => {
  const seq = await read(chart)
  expect(seq.move('m:S>A', 2).text).toBe(
    swap(chart, ['  S-->>-A: Hi\n  Note over A,B: thinks\n', '  Note over A,B: thinks\n  S-->>-A: Hi\n']),
  )
  expect(seq.move('m:A>B#2', 4).text, 'into a frame').toBe(
    swap(chart, ['\n  A->>B: last', ''], ['  loop Every day\n', '  loop Every day\n    A->>B: last\n']),
  )
  expect(seq.move('m:B>A', 10).text, 'out of it').toBe(
    swap(chart, ['    B-->>A: Morning\n', ''], ['  end\n  A->>B', '  end\n  B-->>A: Morning\n  A->>B']),
  )
  expect(seq.move('note:1', 7).text, 'into its second part').toBe(
    swap(chart, ['  Note over A,B: thinks\n', ''], ['else bad\n', 'else bad\n      Note over A,B: thinks\n']),
  )
  expect(seq.move('f:alt#1', 0).text, 'a whole frame').toBe(
    swap(
      chart,
      ['    alt good\n      A->>A: self\n    else bad\n      A-)B: async\n    end\n', ''],
      ['  A->>+S', '  alt good\n    A->>A: self\n  else bad\n    A-)B: async\n  end\n  A->>+S'],
    ),
  )
  expect(seq.move('note:1', 11).text, 'to the end').toBe(
    swap(chart, ['  Note over A,B: thinks\n', '']) + '\n  Note over A,B: thinks',
  )
})

it('takes a frame away with the last thing in it, and keeps the line at the end', async () => {
  const seq = await read(short)
  expect(seq.move('m:B>A', 0).text).toBe('sequenceDiagram\n  B->>A: y\n  A->>B: x\n')
  expect(seq.remove(['m:B>A']).text).toBe('sequenceDiagram\n  A->>B: x\n')
  expect(seq.move('m:A>B', 3).text).toBe('sequenceDiagram\n  loop Day\n    B->>A: y\n  end\n  A->>B: x\n')
})

it('moves the borders of a frame, to take in more or less', async () => {
  const seq = await read(chart)
  const end = seq.closeOf('f:loop#1') as Border
  expect(seq.room(end)).toEqual([5, 10, 11])
  expect(seq.room(border(seq, 'f:loop#1'))).toEqual([0, 1, 2, 3, 4])
  expect(seq.moveBorder(end, 11).text).toBe(swap(chart, ['  end\n  A->>B: last', '    A->>B: last\n  end']))
  expect(seq.moveBorder(end, 5).text).toBe(
    swap(
      chart,
      ['Morning\n', 'Morning\n  end\n'],
      [
        '    alt good\n      A->>A: self\n    else bad\n      A-)B: async\n    end\n  end\n',
        '  alt good\n    A->>A: self\n  else bad\n    A-)B: async\n  end\n',
      ],
    ),
  )
  expect(seq.moveBorder(border(seq, 'f:loop#1'), 2).text).toBe(
    swap(chart, [
      '  Note over A,B: thinks\n  loop Every day\n',
      '  loop Every day\n    Note over A,B: thinks\n',
    ]),
  )
})

it('puts frames around messages and takes them away', async () => {
  const seq = await read(chart)
  expect(seq.wrap(['m:A>S', 'note:1'], 'opt').text).toBe(
    swap(chart, [
      '  A->>+S: Hello<br>there\n  S-->>-A: Hi\n  Note over A,B: thinks\n',
      '  opt\n    A->>+S: Hello<br>there\n    S-->>-A: Hi\n    Note over A,B: thinks\n  end\n',
    ]),
  )
  const alt = '    alt good\n      A->>A: self\n    else bad\n      A-)B: async\n    end\n'
  expect(seq.wrap(['m:A>A', 'm:A>B'], 'loop').text, 'in two parts of another').toBe(
    swap(chart, [
      alt,
      '    loop\n      alt good\n        A->>A: self\n      else bad\n        A-)B: async\n      end\n    end\n',
    ]),
  )
  expect(seq.wrap(['m:A>B#2'], 'loop').text).toBe(
    swap(chart, ['  A->>B: last', '  loop\n    A->>B: last\n  end']),
  )
  expect(seq.unwrap('f:alt#1').text).toBe(swap(chart, [alt, '    A->>A: self\n    A-)B: async\n']))
})

it('changes what a frame is, its title and its parts', async () => {
  const seq = await read(chart)
  expect(seq.setKind('f:alt#1', 'par').text).toBe(swap(chart, ['alt', 'par'], ['else', 'and']))
  expect(seq.setKind('f:alt#1', 'opt').text).toBe(swap(chart, ['alt', 'opt'], ['    else bad\n', '']))
  expect(seq.setTitle('f:loop#1', 'Each hour').text).toBe(swap(chart, ['Every day', 'Each hour']))
  expect(seq.setTitle('f:loop#1', '').text).toBe(swap(chart, ['loop Every day', 'loop']))
  expect(seq.addPart('f:alt#1').text).toBe(swap(chart, ['async\n', 'async\n    else\n']))
})

it('shows and hides numbers', async () => {
  const seq = await read(chart)
  const { text } = seq.toggleNumbers()
  expect(text).toBe(swap(chart, ['sequenceDiagram\n', 'sequenceDiagram\n  autonumber\n']))
  expect((await read(text)).toggleNumbers().text).toBe(chart)
})

it('shows with a bar who works on a message until they answer', async () => {
  const seq = await read(chart)
  const { text } = seq.toggleBar('m:A>S')
  expect(text).toBe(swap(chart, ['->>+', '->>'], ['-->>-', '-->>']))
  expect((await read(text)).toggleBar('m:A>S').text).toBe(chart)
  const open = seq.toggleBar('m:A>B').text
  expect(open, 'without an answer').toBe(chart.replace('A-)B', 'A-)+B') + '\n      deactivate B')
  expect((await read(open)).toggleBar('m:A>B').text).toBe(chart)
  const early = await read(seq.move('m:S>A', 0))
  expect(early.text, 'an answer that comes first').toBe(
    swap(chart, ['  S-->>-A: Hi\n', ''], ['  A->>+S', '  S-->>A: Hi\n  A->>+S']),
  )
})

it('keeps bars on lines of their own with their message', async () => {
  const code = `sequenceDiagram
  A->>B: ask
  activate B
  B-->>A: answer
  deactivate B
  A->>C: other`
  const seq = await read(code)
  expect(seq.insert(1, messageLine('B', 'C', 'new')).text).toBe(
    swap(code, ['  activate B\n', '  activate B\n  B->>C: new\n']),
  )
  expect(seq.move('m:A>C', 0).text).toBe(
    swap(code, ['\n  A->>C: other', ''], ['  A->>B', '  A->>C: other\n  A->>B']),
  )
  expect(seq.move('m:B>A', 2).text).toBe(
    'sequenceDiagram\n  A->>B: ask\n  activate B\n  A->>C: other\n  B-->>A: answer\n  deactivate B',
  )
  expect((await read(seq.remove(['m:A>B']))).text).toBe('sequenceDiagram\n  B-->>A: answer\n  A->>C: other')
})

it('adds messages and notes, and moves a note to other people', async () => {
  const seq = await read(chart)
  expect(seq.insert(3, messageLine('A', 'S', 'x')).text).toBe(swap(chart, ['  loop', '  A->>S: x\n  loop']))
  expect(seq.addNote(1, { place: 'right', people: ['S'] }).text).toContain('there\n  Note right of S: \n')
  const { text } = seq.setNote('note:1', { place: 'right', people: ['B'], text: 'hm' })
  expect(text).toBe(swap(chart, ['over A,B: thinks', 'right of B: hm']))
  const now = await read(seq.insert(3, 'loop\n  A->>B: New\nend'))
  expect(now.focused?.id).toBe('f:loop#1')
})

it('adds, moves, names and removes people', async () => {
  const seq = await read(chart)
  const add = (at: number, kind: string) => seq.addPerson(at, { label: 'New', kind }).text
  expect(add(1, 'box')).toBe(swap(chart, ['  actor', '  participant C as New\n  actor']))
  expect(add(0, 'actor')).toBe(swap(chart, ['  participant A', '  actor C as New\n  participant A']))
  expect(add(3, 'database')).toBe(
    swap(chart, ['  participant S', '  participant S\n  participant C@{ "type": "database" } as New']),
  )
  const swapped = '  actor B as Bob\n  participant A as Ann\n'
  expect(seq.movePerson('A', 1).text).toBe(
    swap(chart, ['  participant A as Ann\n  actor B as Bob\n', swapped]),
  )
  expect(seq.setPerson('S', { label: 'Server' }).text).toBe(
    swap(chart, ['participant S', 'participant S as Server']),
  )
  expect(seq.setPerson('A', { label: 'Anna' }).text).toBe(swap(chart, ['as Ann', 'as Anna']))
  const queue = seq.setPerson('A', { kind: 'queue' }).text
  expect(queue).toBe(swap(chart, ['participant A as', 'participant A@{ "type": "queue" } as']))
  expect((await read(queue)).setPerson('A', { kind: 'box' }).text).toBe(chart)
  expect(seq.removePerson('B').text).toBe(
    swap(
      chart,
      ['  actor B as Bob\n', ''],
      ['A,B', 'A'],
      ['    B-->>A: Morning\n', ''],
      ['      A-)B: async\n', ''],
      ['\n  A->>B: last', ''],
    ),
  )
})

it('removes the links and details of someone with them', async () => {
  const seq = await read(`sequenceDiagram
  link A: Status @ https://example.org
  link B: Status @ https://example.org
  links B: {"Wiki": "https://example.org"}
  properties B: {"class": "x"}
  details B: some
  A->>B: x`)
  const next = await read(seq.removePerson('B'))
  expect(next.text).toBe('sequenceDiagram\n  link A: Status @ https://example.org')
  expect(next.people.map(({ id }) => id)).toEqual(['A'])
})

it('names and changes someone whose name in the code has spaces', async () => {
  const code = `sequenceDiagram
  participant Web App
  Web App->>+My Db: read
  Note over Web App,My Db: slow
  activate Web App
  My Db-->>-Web App: rows
  deactivate Web App
  create actor Old User
  Web App->>Old User: hello
  destroy Old User
  Old User-xWeb App: bye
  link Web App: Status @ https://example.org`
  const seq = await read(code)
  // Mermaid would take `participant Web App as Shop` for one more person.
  const named = seq.setPerson('Web App', { label: 'Shop' })
  expect(named.id).toBe('A')
  expect(named.text).toBe(
    code.replace('participant Web App', 'participant A as Shop').replaceAll('Web App', 'A'),
  )
  expect((await read(named)).people.map(({ label }) => label)).toEqual(['Shop', 'My Db', 'Old User'])

  const shaped = seq.setPerson('My Db', { kind: 'database' })
  expect((await read(shaped)).people).toEqual([
    { id: 'Web App', label: 'Web App', kind: 'box' },
    { id: 'A', label: 'My Db', kind: 'database' },
    { id: 'Old User', label: 'Old User', kind: 'actor' },
  ])
  expect(shaped.text).toContain('  participant A@{ "type": "database" } as My Db\n  Web App->>+A: read\n')
  expect(seq.setPerson('Old User', { label: 'Guest' }).text).toContain('  create actor A as Guest\n')
})

it('keeps a label that is written with the shape', async () => {
  const seq = await read('sequenceDiagram\n  participant x@{ "type": "queue", "alias": "Jobs" }\n  x->>x: a')
  for (const kind of ['box', 'database'])
    expect((await read(seq.setPerson('x', { kind }))).person('x')).toEqual({ id: 'x', label: 'Jobs', kind })
})

it('gives everyone a line of their own when the place or name of one changes', async () => {
  const seq = await read('sequenceDiagram\n  autonumber\n  Ann->>Bob: x\n  Bob->>Eve: y')
  const start = 'sequenceDiagram\n  autonumber\n  participant '
  const rest = '\n  Ann->>Bob: x\n  Bob->>Eve: y'
  const people = (...names: string[]) => start + names.join('\n  participant ') + rest
  expect(seq.movePerson('Eve', 0).text).toBe(people('Eve', 'Ann', 'Bob'))
  expect(seq.setPerson('Bob', { label: 'Robert' }).text).toBe(people('Ann', 'Bob as Robert', 'Eve'))
  expect(seq.setPerson('Ann', { kind: 'actor' }).text).toContain('  actor Ann\n  participant Bob\n')
  expect(seq.addPerson(3, { label: 'New' }).text).toBe(people('Ann', 'Bob', 'Eve', 'A as New'))
})

it('keeps the boxes around people', async () => {
  const seq = await read(team)
  const inside = (await read(seq.movePerson('A', 1))).people.map(({ id }) => id)
  expect(inside).toEqual(['B', 'A', 'C', 'D'])
  expect(seq.movePerson('A', 2).text).toBe(
    swap(team, ['  participant A\n', ''], ['  end\n', '  end\n  participant A\n']),
  )
  expect((await read(seq.movePerson('D', 0))).people.map(({ id }) => id)).toEqual(['D', 'A', 'B', 'C'])
})

it('keeps the lines that bring someone in with their message', async () => {
  const seq = await read(
    'sequenceDiagram\n  A->>B: x\n  create participant C\n  B->>C: make\n  destroy C\n  B-xC: gone\n  A->>B: y',
  )
  expect(seq.move('m:A>B', 1).text).toBe(
    'sequenceDiagram\n  create participant C\n  B->>C: make\n  A->>B: x\n  destroy C\n  B-xC: gone\n  A->>B: y',
  )
  expect(seq.setPerson('C', { kind: 'actor' }).text).toContain('\n  create actor C\n')
})

it('leaves code alone that has several parts in one line', async () => {
  for (const line of ['A->>B: x; B->>A: y', 'loop a; A->>B: x; end'])
    await expect(read(`sequenceDiagram\n  ${line}`)).rejects.toThrow(OnlyCode)
  await expect(read('sequenceDiagram; A->>B: x')).rejects.toThrow(OnlyCode)
  expect((await read('sequenceDiagram\n  A->>B: x; %% why')).get('m:A>B')).toMatchObject({ text: 'x' })
})

const words = (text: string) =>
  text
    .split(/\s+/)
    .map((word) => word.replace(/>>[+-]/, '>>'))
    .sort()
    .join(' ')
const messages = ({ tokens }: Sequence) => tokens.filter(({ type }) => type === 'message').length

it.each([chart, team, short])('loses nothing, wherever something is moved', async (code) => {
  const seq = await read(code)
  for (const token of seq.tokens) {
    const { id, type } = token
    if (type !== 'close' && type !== 'section') {
      for (let slot = 0; slot <= seq.tokens.length - seq.span(id).length; slot++) {
        const next = await read(seq.move(id, slot)),
          at = next.focused!
        expect(messages(next)).toBe(messages(seq))
        expect(at.type === type && at.text === token.text, `${id} to ${slot}`).toBe(true)
        // It is less when a frame went away.
        if (next.tokens.length !== seq.tokens.length) continue
        expect(at.index).toBe(slot)
        expect(words(next.text)).toBe(words(code))
      }
    }
    if (!('of' in token)) continue
    for (const slot of seq.room(token)) {
      const next = await read(seq.moveBorder(token, slot))
      expect(words(next.text)).toBe(words(code))
      expect(next.tokens[slot].type).toBe(type)
    }
  }
})

it('gives every kind of frame that Mermaid has', async () => {
  const seq = await read(short)
  for (const kind of Object.keys(frames) as (keyof typeof frames)[])
    expect((await read(seq.setKind('f:loop#1', kind))).focused).toMatchObject({ kind, text: 'Day' })
})
