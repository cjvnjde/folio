import type { Revision } from './types'

// The sync log is lossless. Collapse uninterrupted typing only in the viewer.
// Keep fork points, merges and the original creation individually addressable.
export function historyGroups(rows: Revision[]) {
  const forks = new Set(rows.map((r) => r.branchFrom).filter(Boolean))
  const groups: Revision[][] = []
  for (const row of rows) {
    const group = groups.at(-1)
    const next = group?.at(-1)
    if (
      group &&
      next &&
      row.revision > 1 &&
      next.revision === row.revision + 1 &&
      !next.branchFrom &&
      !forks.has(row.revision) &&
      !forks.has(next.revision) &&
      !next.merge &&
      !row.merge &&
      next.alternative === undefined &&
      row.alternative === undefined &&
      row.source === 'browser' &&
      next.source === row.source &&
      next.actor === row.actor &&
      row.path === next.path &&
      row.deleted === next.deleted &&
      row.kind === 'note' &&
      Math.abs(Date.parse(next.at) - Date.parse(row.at)) < 60_000
    ) {
      group.push(row)
    } else groups.push([row])
  }
  return groups
}

// A restore starts a new line of edits. Keep the fork label alongside its
// descendants even after the next pause splits them into separate groups.
export function historyBranches(rows: Revision[]) {
  const branches: { parent?: number; groups: Revision[][] }[] = []
  let branch: (typeof branches)[number] | undefined
  for (const group of historyGroups(rows)) {
    if (!branch) {
      branch = { groups: [] }
      branches.push(branch)
    }
    branch.groups.push(group)
    const parent = group.at(-1)?.branchFrom
    if (parent) {
      branch.parent = parent
      branch = undefined
    }
  }
  return branches
}
