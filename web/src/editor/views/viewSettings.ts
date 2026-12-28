import { applyChanges, inOrder, type Change } from '../text/textChanges'
import { either, isPlain, readYaml, unusual, YamlEditing, type Plain } from '../parts/yamlSettings'

// The settings of a dynamic view are YAML in the note. The toolbar of a view
// changes them there, and leaves everything else in the YAML as it was written.

export type FilterValue = Plain
export const layouts = ['table', 'list', 'board', 'cards', 'calendar'] as const
export type Layout = (typeof layouts)[number]

export interface ViewSettings {
  /** Whether it shows tasks, and not notes. */
  tasks: boolean
  layout: Layout
  /** The folder it is limited to, or nothing. */
  folder: string
  columns: string[]
  /** The value that each of these properties must have. */
  filters: Map<string, FilterValue>
  /** A column, with a minus sign in front to start with the last one. */
  sort: string
  limit: number
  /** The property with the days for a calendar, or nothing for `date`. */
  date: string
  /** The property that puts the rows into groups, or nothing. */
  group: string
  /** The values of the groups that come first, in this order. The rows without one have ''. */
  order: string[]
  /** The values of the groups that don't show. */
  hidden: string[]
}

/**
 * Writes settings into the note of a view, so that it stays as it is shown. What somebody has
 * `chosen` is a step to undo, and throws if this YAML can only be changed by hand.
 */
export type KeepSettings = (settings: Partial<ViewSettings>, chosen?: boolean) => void

export const MOST_COLUMNS = 20
export const MOST_ROWS = 500

const names = [
  'source',
  'layout',
  'folder',
  'columns',
  'filters',
  'sort',
  'limit',
  'date',
  'group',
  'order',
  'hidden',
]
const usual = (tasks: boolean) => (tasks ? ['task', 'note', 'done'] : ['note', 'status', 'tags'])

/** Reads the YAML of a view. The error of one that can't be drawn says what to correct. */
export function readSettings(text: string): ViewSettings {
  const found = readYaml(text, names, 'source: notes')
  const source: unknown = found.get('source') ?? 'notes'
  if (source !== 'notes' && source !== 'tasks') throw new Error('“source” is notes or tasks.')
  const written: unknown = found.get('layout') ?? 'table'
  const layout = layouts.find((one) => one === written)
  if (!layout) throw new Error(`“layout” is ${either(layouts)}.`)
  const folder: unknown = found.get('folder') ?? ''
  if (typeof folder !== 'string') throw new Error('“folder” is the path of a folder, such as Projects.')
  const columns: unknown = found.get('columns') ?? usual(source === 'tasks')
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    columns.length > MOST_COLUMNS ||
    !columns.every((name): name is string => typeof name === 'string' && !!name)
  )
    throw new Error(`“columns” is a list of 1 to ${MOST_COLUMNS} names, such as [note, status].`)
  const filters: unknown = found.get('filters') ?? new Map()
  if (
    !(filters instanceof Map) ||
    ![...filters].every(([name, value]) => typeof name === 'string' && isPlain(value))
  )
    throw new Error('“filters” has one value for each property, such as {status: active}.')
  const sort: unknown = found.get('sort') ?? 'note'
  if (typeof sort !== 'string')
    throw new Error('“sort” is one name, with a minus sign in front to start with the last one.')
  const limit: unknown = found.get('limit') ?? 100
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MOST_ROWS)
    throw new Error(`“limit” is a number from 1 to ${MOST_ROWS}.`)
  const date: unknown = found.get('date') ?? ''
  if (typeof date !== 'string') throw new Error('“date” is the name of one property, such as due.')
  const group: unknown = found.get('group') ?? ''
  if (typeof group !== 'string') throw new Error('“group” is the name of one property, such as status.')
  const values = (name: string) => {
    const list: unknown = found.get(name) ?? []
    if (!Array.isArray(list) || !list.every((value) => value === null || isPlain(value)))
      throw new Error(`“${name}” is a list of values that the groups have, such as [Active, Done].`)
    return list.map((value) => String(value ?? ''))
  }
  return {
    tasks: source === 'tasks',
    layout,
    folder: folder.replace(/^\/+|\/+$/g, ''),
    columns,
    filters,
    sort,
    limit,
    date,
    group,
    order: values('order'),
    hidden: values('hidden'),
  }
}

/**
 * The order to write down so that the groups stay as they are shown. Those behind `last` follow
 * by name anyway, unless all of them are few.
 */
export function orderOf(values: string[], last: number, { order, hidden }: ViewSettings) {
  // One that was not in the order yet makes it longer.
  const first = values.length <= 20 ? [...values] : values.slice(0, Math.max(last, order.length) + 1)
  // The rows without a value come last anyway. Written down, their group would stay without any.
  if (first.at(-1) === '' && !order.includes('')) first.pop()
  return [...first, ...order.filter((value) => hidden.includes(value))]
}

/** The property that has the days of a calendar. */
export const dateOf = ({ date }: Pick<ViewSettings, 'date'>) => date || 'date'

/** The property that makes the groups. A board has columns, even if none is chosen. */
export const groupOf = ({ group, layout, tasks }: Pick<ViewSettings, 'group' | 'layout' | 'tasks'>) =>
  group || (layout === 'board' ? (tasks ? 'done' : 'status') : '')

/** Whether a column has a property, and not where the note is or what it is called. */
export const ofNote = (name: string) => !['note', 'path', 'folder'].includes(name)

const ofNotes = (name: string) => name !== 'task' && name !== 'done'

/** What else changes when a view shows tasks in place of notes, or the other way round. */
export function otherSource({ tasks, columns, filters, sort, group }: ViewSettings): Partial<ViewSettings> {
  const change: Partial<ViewSettings> = { tasks: !tasks }
  if (same(columns, usual(tasks))) change.columns = usual(!tasks)
  else if (!tasks) change.columns = [...new Set(['task', ...columns])].slice(0, MOST_COLUMNS)
  else {
    const kept = columns.filter(ofNotes)
    change.columns = kept.length ? kept : ['note']
  }
  // Notes have no tasks to go by.
  if (tasks) {
    change.filters = new Map([...filters].filter(([name]) => ofNotes(name)))
    if (!ofNotes(sort.replace(/^-/, ''))) change.sort = 'note'
    if (!ofNotes(group)) Object.assign(change, { group: '', order: [], hidden: [] })
  }
  return change
}

const same = (one: string[], other: string[]) => one.join('\n') === other.join('\n')

const comparable = ({ filters, ...others }: ViewSettings) =>
  JSON.stringify([[...filters].sort(([a], [b]) => a.localeCompare(b)), others])

/**
 * The changes that give the YAML of a view these settings and touch nothing else in
 * it. Throws when it is written in a way that this can't follow.
 */
export function changeSettings(text: string, wanted: Partial<ViewSettings>): Change[] {
  const before = readSettings(text)
  const after = { ...before, ...wanted }
  const { tasks, layout, folder, columns, filters, sort, limit, date, group } = after
  const editing = new YamlEditing(text)
  if (tasks !== before.tasks) editing.set('source', tasks ? 'tasks' : 'notes')
  if (layout !== before.layout) editing.set('layout', layout)
  if (folder !== before.folder) {
    if (folder) editing.set('folder', folder)
    else editing.remove('folder', '')
  }
  // Columns that are not written follow the source.
  if (!same(columns, editing.has('columns') ? before.columns : usual(tasks))) editing.list('columns', columns)
  if (wanted.filters) editing.map('filters', filters)
  if (sort !== before.sort) editing.set('sort', sort)
  if (limit !== before.limit) editing.set('limit', limit)
  if (date !== before.date) {
    if (date) editing.set('date', date)
    else editing.remove('date', '')
  }
  if (group !== before.group) {
    if (group) editing.set('group', group)
    else editing.remove('group', '')
  }
  for (const name of ['order', 'hidden'] as const)
    if (!same(after[name], before[name])) editing.list(name, after[name])
  const changes = editing.changes.sort(inOrder)
  if (comparable(readSettings(applyChanges(text, changes))) !== comparable(after)) throw unusual()
  return changes
}

/**
 * What the toolbar of a view shows. It has no settings when it can't change them. The
 * message says why, unless the view says it itself, in place of what it lists.
 */
export function openSettings(text: string): { settings: ViewSettings | null; message: string } {
  let settings: ViewSettings
  try {
    settings = readSettings(text)
  } catch {
    return { settings: null, message: '' }
  }
  try {
    new YamlEditing(text)
    return { settings, message: '' }
  } catch (error) {
    return { settings: null, message: (error as Error).message }
  }
}
