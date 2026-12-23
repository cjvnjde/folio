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
    ['a deletion', { deleted: true }, 'Moved to Trash'],
    ['an old version', { branchFrom: 2 }, 'Restored v2'],
  ])('describes %s', (_, row, text) => {
    expect(describeEdit(row)).toBe(text)
  })

  it('starts a long line near the change', () => {
    const start = 'All of us will meet at the northern jetty at '
    expect(describeEdit({ text: start + 'nine' }, { text: start + 'ten' })).toBe(
      '…northern jetty at -ten-+nine+',
    )
  })

  it('needs an older version, except for the first one', () => {
    expect(describeChange(base)).toEqual([])
    expect(describeChange({ ...base, revision: 1 })).toEqual([{ text: 'Created' }])
  })
})
