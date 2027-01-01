import { diffLines, diffWordsWithSpace } from 'diff'
import { parseSheet, type Tab } from '../editor/sheet/sheetFile'
import { fragment } from '../markdown/plain'
import type { Revision } from '../api'
import { canvasPath, sheetPath, tablePath, textPath } from '../vault/fileTypes'
import { dirname } from '../vault/paths'
import { label } from '../vault/titles'

// A pause this long starts another entry in the list.
const pause = 10 * 60_000

/** The text of a version. A file has one only if it is text. */
export const versionText = ({ kind, size, text }: Revision) =>
  text ?? (kind === 'note' || !size ? '' : undefined)

// What is changed in Folio itself, in many small saves.
const editable = ({ kind, path }: Revision) =>
  kind === 'note' || [textPath, tablePath, canvasPath, sheetPath].some((type) => type.test(path))

// What a merge did. Every save made outside Folio also carries a note about its
// time, which is no merge.
export function mergeNote({ merge = '' }: Revision) {
  return merge
    .split('; ')
    .filter((note) => note !== 'external edit (observed time)')
    .join('; ')
}

// The sync log is lossless. Collapse a stretch of edits only in the viewer.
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
      !mergeNote(next) &&
      !mergeNote(row) &&
      next.alternative === undefined &&
      row.alternative === undefined &&
      next.source === row.source &&
      next.actor === row.actor &&
      row.path === next.path &&
      row.deleted === next.deleted &&
      editable(row) &&
      Math.abs(Date.parse(next.at) - Date.parse(row.at)) < pause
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

export interface Change {
  text: string
  kind?: 'added' | 'removed'
}

// The first visible difference from the version before, with a few words around
// it. The rest of the changes are in the preview.
export function describeChange(row: Revision, before?: Revision): Change[] {
  if (row.revision === 1) return [{ text: 'Created' }]
  if (!before) return []
  if (row.deleted !== before.deleted)
    return [{ text: row.deleted ? 'Moved to trash' : 'Restored from trash' }]
  const old = versionText(before),
    text = versionText(row)
  if (old === undefined || text === undefined)
    return [{ text: row.path === before.path ? 'File replaced' : moved(row, before) }]
  if (old === text) {
    if (row.path !== before.path) return [{ text: moved(row, before) }]
    return [{ text: row.branchFrom ? `Restored v${row.branchFrom}` : 'No changes to the text' }]
  }
  const inSheet = sheetPath.test(row.path) && sheetChange(old, text)
  if (inSheet) return inSheet
  const lines = diffLines(old, text, { maxEditLength: 500 })
  if (!lines) return [{ text: 'Rewritten' }]
  const edits: [string, string][] = []
  lines.forEach(({ added, removed, value }, i) => {
    if (!added && !removed) return
    const together = i > 0 && (lines[i - 1].added || lines[i - 1].removed)
    if (!together) edits.push(['', ''])
    edits.at(-1)![added ? 1 : 0] += value
  })
  // Markup, link addresses and code languages only show as Markdown.
  const read = row.kind === 'note' ? [fragment, oneLine] : [oneLine]
  for (const way of read) {
    const found = firstEdit(edits, way)
    if (found) return found
  }
  return [{ text: 'Spacing' }]
}

/** The first cell of a sheet that is different, or what else changed. */
function sheetChange(old: string, text: string): Change[] | undefined {
  let before: Tab[], now: Tab[]
  try {
    before = parseSheet(old).tabs
    now = parseSheet(text).tabs
  } catch {
    return // It was broken, so its text says more.
  }
  for (const { id, name, cells = {} } of now) {
    const tab = before.find((tab) => tab.id === id)
    if (!tab) return [{ text: 'New tab ' }, { text: name, kind: 'added' }]
    const { cells: had = {} } = tab
    const at = [...Object.keys(cells), ...Object.keys(had)].find((at) => cells[at] !== had[at])
    if (!at) continue
    const change: Change[] = [{ text: `${now.length > 1 ? `${name}!` : ''}${at}: ` }]
    if (had[at] !== undefined) change.push({ text: String(had[at]), kind: 'removed' })
    if (cells[at] !== undefined) change.push({ text: String(cells[at]), kind: 'added' })
    return change
  }
  const gone = before.find(({ id }) => !now.some((tab) => tab.id === id))
  if (gone) return [{ text: 'Removed tab ' }, { text: gone.name, kind: 'removed' }]
  return [{ text: 'Formatting' }]
}

function oneLine(source: string) {
  return source.replace(/\s+/g, ' ').trim()
}

// A paragraph is one long line, and can differ only at its end. This takes a piece of
// both texts from a little before they differ in more than spacing. Some have no spaces,
// so a long word counts as several.
function fromDifference(edit: [string, string]) {
  const [removed, added] = edit.map((text) => text.match(/\s*\S{1,20}/gu) ?? [])
  let same = 0
  while (same < removed.length && removed[same].trim() === added[same]?.trim()) same++
  const start = Math.max(0, same - 8)
  return [removed, added].map((words) =>
    words
      .slice(start, start + 200)
      .join('')
      .slice(0, 1000),
  )
}

function firstEdit(edits: [string, string][], read: (source: string) => string): Change[] | undefined {
  for (const edit of edits) {
    const [removed, added] = fromDifference(edit).map((source) => read(source).slice(0, 300))
    const parts = diffWordsWithSpace(removed, added)
    const first = parts.findIndex((part) => (part.added || part.removed) && part.value.trim())
    if (first < 0) continue
    const start = parts[first - 1]?.value ?? ''
    return [
      ...(start ? [{ text: start.length > 24 ? '…' + start.slice(-20).replace(/^\S*\s/, '') : start }] : []),
      ...parts.slice(first).map(({ value, added, removed }) => ({
        text: value,
        kind: added ? ('added' as const) : removed ? ('removed' as const) : undefined,
      })),
    ]
  }
}

function moved(row: Revision, before: Revision) {
  const name = label(before)
  return name === label(row)
    ? `Moved from ${dirname(before.path) || 'the vault root'}`
    : `Renamed from ${name}`
}
