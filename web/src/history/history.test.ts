import { describe, expect, it } from 'vitest'
import { describeChange, historyBranches, historyGroups } from './history'
import type { Revision } from '../api'

it('groups a stretch of saves until a long pause but preserves branches and alternatives', () => {
  const rows = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(
    (revision) =>
      ({
        revision,
        source: 'browser',
        actor: 'owner',
        at: new Date((revision * 60 + (revision > 8 ? 1130 : 0)) * 1000).toISOString(),
        kind: 'note',
        branchFrom: revision === 7 ? 4 : undefined,
        alternative: revision === 5 ? 'alt' : undefined,
      }) as Revision,
  )
  expect(historyGroups(rows).map((g) => g.map((r) => r.revision))).toEqual([
    [10, 9],
    [8, 7],
    [6],
    [5],
    [4],
    [3, 2],
    [1],
  ])
})

it('shows branch ancestry after pauses and nested restores', () => {
  const rows = [6, 5, 4, 3, 2, 1].map(
    (revision) => ({ revision, branchFrom: revision === 6 ? 4 : revision === 4 ? 1 : undefined }) as Revision,
  )
  const branches = historyBranches(rows)
  expect(branches.map((b) => [b.parent, b.groups.flat().map((r) => r.revision)])).toEqual([
    [4, [6]],
    [1, [5, 4]],
    [undefined, [3, 2, 1]],
  ])
})

it('groups saves from outside Folio, but not with others or with real merges', () => {
  const external = 'external edit (observed time)'
  const rows = [
    { source: 'external', merge: external },
    { source: 'external', merge: external },
    { source: 'external', merge: `${external}; combined both edits` },
    { source: 'browser' },
    { source: 'browser' },
    { source: 'browser' },
  ].map(
    (row, i) =>
      ({ ...row, revision: 6 - i, actor: 'owner', at: '2026-01-02T03:04:05Z', kind: 'note' }) as Revision,
  )
  expect(historyGroups(rows).map((g) => g.map((r) => r.revision))).toEqual([[6, 5], [4], [3, 2], [1]])
})

it('groups the small saves of what is edited in Folio, and shows each new version of other files', () => {
  const groups = (path: string) =>
    historyGroups(
      [3, 2, 1].map(
        (revision) =>
          ({ revision, path, kind: 'asset', source: 'browser', at: '2026-01-02T03:04:05Z' }) as Revision,
      ),
    ).map((g) => g.map((r) => r.revision))
  for (const path of ['Trails.csv', 'config.yaml', 'Plan.excalidraw'])
    expect(groups(path)).toEqual([[3, 2], [1]])
  expect(groups('Photo.png')).toEqual([[3], [2], [1]])
})

describe('changes of a version', () => {
  const base = {
    revision: 2,
    kind: 'note',
    path: 'Trips/Lake.md',
    text: '# Lake\n\nBring a **boat**.\n',
  } as Revision
  const describeEdit = (row: Partial<Revision>, before: Partial<Revision> = {}) =>
    describeChange({ ...base, revision: 3, ...row }, { ...base, ...before })
      .map(({ text, kind }) => (kind === 'added' ? `+${text}+` : kind === 'removed' ? `-${text}-` : text))
      .join('')

  it.each<[string, Partial<Revision>, string]>([
    ['new text', { text: base.text + '- [ ] Pack\n- [ ] Book\n' }, '+☐ Pack ☐ Book+'],
    ['removed text', { text: '# Lake\n' }, '-Bring a boat.-'],
    ['a new word', { text: '# Lake\n\nBring a **canoe**.\n' }, 'Bring a -boat-+canoe+.'],
    ['a table row', { text: base.text + '| Bay | 90 |\n' }, '+Bay · 90+'],
    ['only markup', { text: '## Lake\n\nBring a **boat**.\n' }, '#+#+ Lake'],
    ['only spacing', { text: '# Lake\n\n\nBring a **boat**.\n' }, 'Spacing'],
    ['a new name', { path: 'Trips/Sea.md' }, 'Renamed from Lake'],
    ['another folder', { path: 'Lake.md' }, 'Moved from Trips'],
    ['a deletion', { deleted: true }, 'Moved to trash'],
    ['an old version', { branchFrom: 2 }, 'Restored v2'],
  ])('describes %s', (_, row, text) => {
    expect(describeEdit(row)).toBe(text)
  })

  it.each<[string, object[], string]>([
    ['a cell', [{ id: 'a', name: 'Trip', layout: 'x', cells: { A1: 'Hotel', B1: 412 } }], 'B1: -400-+412+'],
    ['a new cell', [{ id: 'a', name: 'Trip', cells: { A1: 'Hotel', A2: true, B1: 400 } }], 'A2: +true+'],
    ['a cleared cell', [{ id: 'a', name: 'Trip', cells: { B1: 400 } }], 'A1: -Hotel-'],
    [
      'looks',
      [{ id: 'a', name: 'Trip', cells: { A1: 'Hotel', B1: 400 }, looks: { A1: { bold: true } } }],
      'Formatting',
    ],
    [
      'a new tab',
      [
        { id: 'a', name: 'Trip', cells: { A1: 'Hotel', B1: 400 } },
        { id: 'b', name: 'Gear' },
      ],
      'New tab +Gear+',
    ],
    ['another tab', [{ id: 'b', name: 'Gear' }], 'New tab +Gear+'],
  ])('describes %s in a sheet', (_, tabs, text) => {
    const sheet = (tabs: object[]) => JSON.stringify({ type: 'folio-sheet', version: 1, tabs })
    const before = [{ id: 'a', name: 'Trip', cells: { A1: 'Hotel', B1: 400 } }]
    const path = 'Trips/assets/Budget.sheet'
    expect(describeEdit({ path, text: sheet(tabs) }, { path, text: sheet(before) })).toBe(text)
  })

  it('starts a long line near the change', () => {
    const start = 'All of us will meet at the northern jetty at '
    expect(describeEdit({ text: start + 'nine' }, { text: start + 'ten' })).toBe(
      '…northern jetty at -ten-+nine+',
    )
  })

  const long = 'We row along the shore and back. '.repeat(60)
  it.each([
    ['a word', `${long}Bring **tea** today.`, 'back. Bring -cake-+tea+ today.'],
    ['words at the end', `${long}Bring **cake** today. And milk.`, 'Bring cake today.+ And milk.+'],
    ['a word after other spacing', `${long.replace(' ', '  ')}Bring **tea** today.`, '-cake-+tea+'],
    ['a word behind a link', `${long}Bring **cake** [now](a/b.md).`, 'Bring cake -today-+now+.'],
    ['only spacing', `${long} Bring **cake** today.`, 'Spacing'],
  ])('finds %s far into a paragraph', (_, text, change) => {
    expect(describeEdit({ text }, { text: `${long}Bring **cake** today.` })).toContain(change)
  })

  it('finds a change far into text without spaces', () => {
    const start = '湖畔を歩いて帰ります。'.repeat(200)
    expect(describeEdit({ text: start + '茶🍵' }, { text: start + '茶🍶' })).toMatch(/-.*🍶-\+.*🍵\+$/)
    const file = { kind: 'asset', path: 'data.json', size: 9 } as const
    const json = `[${'{"a":1},'.repeat(900)}`
    const change = describeEdit({ ...file, text: json + '2]' }, { ...file, text: json + '3]' })
    expect(change).toMatch(/-3-\+2\+/)
  })

  it('needs an older version, except for the first one', () => {
    expect(describeChange(base)).toEqual([])
    expect(describeChange({ ...base, revision: 1 })).toEqual([{ text: 'Created' }])
  })

  it.each<[string, Partial<Revision>, Partial<Revision>, string]>([
    ['a cell of a table', { text: 'Tea;280\n' }, { text: 'Tea;320\n' }, 'Tea;-320-+280+'],
    ['code that looks like Markdown', { text: '# two\n' }, { text: '# one\n' }, '# -one-+two+'],
    ['a cleared file', { size: 0 }, { text: 'one' }, '-one-'],
    ['what is no text', { hash: 'b' }, { hash: 'a' }, 'File replaced'],
    ['text that was no text', { text: 'one' }, {}, 'File replaced'],
    ['another name', { text: 'one', path: 'new.csv' }, { text: 'one' }, 'Renamed from old.csv'],
  ])('describes %s in a file', (_, row, before, text) => {
    const file = { kind: 'asset', path: 'old.csv', size: 9, text: undefined } as const
    expect(describeEdit({ ...file, ...row }, { ...file, ...before })).toBe(text)
  })
})
