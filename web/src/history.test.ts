import { expect, it } from 'vitest'
import { historyBranches, historyGroups } from './history'
import type { Revision } from './types'

it('groups uninterrupted saves across clock boundaries but preserves branches and alternatives', () => {
  const rows = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(
    (revision) =>
      ({
        revision,
        source: 'browser',
        actor: 'owner',
        at: new Date((revision * 6 + (revision > 8 ? 113 : 0)) * 1000).toISOString(),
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
