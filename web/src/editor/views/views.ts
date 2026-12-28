import dayjs from 'dayjs'
import { dateLabel, editTime } from '../../vault/dates'
import { keepsBlanks } from '../../vault/noteFolders'
import { dirname, entryAt, noteName } from '../../vault/paths'
import { byName, folded } from '../../lib/text'
import { taskLabel, type Task } from '../../markdown/noteChanges'
import { noteTags } from '../../markdown/noteTags'
import { properties, type PropertyType } from '../../markdown/properties'
import { groupTags, hasTag } from '../../markdown/tags'
import { eachLimited } from '../../lib/eachLimited'
import type { Entry } from '../../api'
import type { EditorProps } from '../types'
import { markdownSupport } from '../../markdown/grammar'
import { ofNote, type FilterValue, type ViewSettings } from './viewSettings'

type Row = Map<string, string>
interface Summary {
  fields: Row
  types: Map<string, PropertyType>
  tasks: Task[]
  /** The tags in the property, without those in the text. */
  tags: string
}
export type Summaries = Map<Entry, Summary>

/** One row of a view: a note, or one of its tasks. */
export interface ViewRow {
  /** Tells the rows apart, also after a change. */
  key: string
  entry: Entry
  data: Row
  summary: Summary
  task?: Task
}

/** The values in a list. */
export const items = (value: string) => value.split(', ').filter(Boolean)

// A tag in a property can be written with its "#".
const bare = (tag: string) => tag.replace(/^#/, '')
/** Whether two spellings are one tag for a view: with capitals or without, with "#" or without, in any form. */
export const sameTag = (one: string, other: string) => folded(bare(one)) === folded(bare(other))

export function summarize(text: string, includeTasks: boolean, includeTags = true): Summary {
  // A text with several lines has no place in a row.
  const header = properties(text).fields.filter(({ block }) => !block)
  const fields = new Map(header.map((f) => [f.name, f.value]))
  const types = new Map(header.map((f) => [f.name, f.type]))
  // Those in the text count as much as those in the property.
  const tags = includeTags ? noteTags(text).map(({ name }) => name) : []
  const own = fields.get('tags') ?? ''
  const listed = types.get('tags') === 'List' ? items(own) : []
  const all = [...listed.map(bare), ...tags].filter(Boolean)
  if (all.length) {
    fields.set('tags', [...new Map(all.map((tag) => [folded(tag), tag])).values()].join(', '))
    types.set('tags', 'List')
  }
  const tasks: Task[] = []
  if (includeTasks && text.includes('[')) {
    markdownSupport.language.parser.parse(text).iterate({
      enter(node) {
        if (node.name !== 'TaskMarker' && node.name !== 'TaskShorthand') return
        tasks.push({
          at: node.from,
          label: taskLabel(text, node.to),
          done: /x/i.test(text.slice(node.from, node.to)),
        })
      },
    })
  }
  return { fields, types, tasks, tags: own }
}

export function selectRows(config: Pick<ViewSettings, 'tasks' | 'filters' | 'sort'>, notes: Summaries) {
  const rows: ViewRow[] = []
  for (const [entry, summary] of notes) {
    const { fields, types, tasks } = summary
    for (const task of config.tasks ? tasks : [undefined]) {
      const data: Row = new Map(fields)
      if (task) data.set('task', task.label).set('done', String(task.done))
      data.set('note', noteName(entry.path))
      data.set('path', entry.path)
      data.set('folder', dirname(entry.path))
      const edited = editTime(entry)
      if (edited && !fields.has('edited')) data.set('edited', new Date(edited).toISOString())
      if (
        [...config.filters].every(([key, v]) => {
          const value = data.get(key)
          return (
            value !== undefined &&
            (value === String(v) ||
              (key === 'tags' && items(value).some((tag) => hasTag(tag, bare(String(v))))) ||
              (typeof v === 'number' && !!value && Number(value) === v) ||
              (types.get(key) === 'List' && fields.get(key) === value && items(value).includes(String(v))))
          )
        })
      )
        rows.push({ key: task ? `${entry.id} ${task.at}` : entry.id, entry, data, summary, task })
    }
  }
  return rows.sort(inOrder(config.sort, rows))
}

/**
 * The order for the values of a column: that of names, unless all of them are numbers. In names,
 * 4.5 comes before 4.25, and -5 before -10. That is right for versions, which 1.10 tells of.
 */
function orderOf(column: string, values: string[]) {
  const areNumbers = ofNote(column) && values.every((value) => Number.isFinite(Number(value)))
  const areVersions =
    values.some((value) => /^\d+\.\d*0$/.test(value)) && !values.some((value) => value.startsWith('-'))
  if (!areNumbers || areVersions) return byName
  // Those without a value stay in front.
  return (a: string, b: string) => (a && b ? Number(a) - Number(b) : 0) || byName(a, b)
}

function inOrder(sort: string, rows: ViewRow[]) {
  const desc = sort.startsWith('-')
  const key = desc ? sort.slice(1) : sort
  const valueOf = ({ data }: ViewRow) => data.get(key) ?? ''
  const compare = orderOf(key, rows.map(valueOf))
  return (a: ViewRow, b: ViewRow) =>
    (desc ? -1 : 1) * compare(valueOf(a), valueOf(b)) || byName(a.entry.path, b.entry.path)
}

/** The rows of a group with one more of the view, in the place that it has once it is in the group. */
export function withRow(
  group: Group,
  row: ViewRow,
  all: ViewRow[],
  { group: name, sort }: Pick<ViewSettings, 'group' | 'sort'>,
) {
  const { value, rows } = group
  if (rows.some(({ key }) => key === row.key)) return rows
  const next = { ...row, data: new Map(row.data).set(name, value) }
  const compare = inOrder(sort, [...all, next])
  // Tasks of the same note stay in its order.
  const places = new Map(all.map(({ key }, i) => [key, i]))
  const at = rows.findIndex(
    (other) => (compare(next, other) || places.get(row.key)! - places.get(other.key)!) < 0,
  )
  return rows.toSpliced(at < 0 ? rows.length : at, 0, row)
}

/** A value as a property would have it: of the last edit only the day. */
export const plainValue = (name: string, value: string) =>
  name === 'edited' && /T.*Z$/.test(value) ? dayjs(value).format('YYYY-MM-DD') : value

export interface Group {
  /** What the rows have in common, or nothing for those without a value. */
  value: string
  rows: ViewRow[]
}

/**
 * Puts rows into groups by the values of a property. One with a list is in several of them.
 * The groups in `order` come first and are there without any rows too, then all others by name,
 * then the one without a value.
 */
export function groupRows(
  rows: ViewRow[],
  { tasks, group, order, hidden, sort }: Pick<ViewSettings, 'tasks' | 'group' | 'order' | 'hidden' | 'sort'>,
): Group[] {
  // Something that is ticked or not has both groups.
  const ticks =
    (tasks && group === 'done') || rows.some(({ summary }) => summary.types.get(group) === 'Checkbox')
  const wanted = [...new Set([...order, ...(ticks ? ['false', 'true'] : [])])]
  const groups = new Map(wanted.map((value): [string, Group] => [value, { value, rows: [] }]))
  // The same tag can be written in capitals elsewhere.
  const same = (value: string) => (group === 'tags' ? folded(value) : value)
  const known = new Map(wanted.map((value) => [same(value), value]))
  for (const row of rows) {
    const value = row.data.get(group) ?? ''
    const listed = row.summary.types.get(group) === 'List' && row.summary.fields.get(group) === value
    const values = listed ? items(value) : [plainValue(group, value)]
    for (const one of values.length ? values : ['']) {
      const name = known.get(same(one)) ?? one
      known.set(same(one), name)
      const found = groups.get(name)
      if (found) found.rows.push(row)
      else groups.set(name, { value: name, rows: [row] })
    }
  }
  const others = [...groups.keys()].filter((value) => !order.includes(value))
  const compare = orderOf(group, others)
  others.sort((a, b) => Number(!a) - Number(!b) || (sort === '-' + group ? compare(b, a) : compare(a, b)))
  const left = new Set(hidden.map(same))
  return [...new Set([...order, ...others])]
    .filter((value) => !left.has(same(value)))
    .map((value) => groups.get(value)!)
}

/** Tells a row from the others when it moves. One with a list can be in several groups. */
export const glideId = ({ key, summary }: ViewRow, group: string, value: string) =>
  summary.types.get(group) === 'List' ? `${key} ${value}` : key

/** What a group is called. */
export const groupLabel = (group: string, value: string, tasks: boolean) =>
  value ? valueLabel(group, value, tasks) : 'No ' + columnLabel(group, tasks)

/** Which kind of value a property has: in this row, or in most of the others. */
export function typeOf(notes: Summaries, name: string, row?: ViewRow): PropertyType {
  if (name === 'tags') return 'List'
  const own = row?.summary
  if (own?.fields.get(name)) return own.types.get(name)!
  const counts = new Map<PropertyType, number>()
  for (const { fields, types } of notes.values())
    if (fields.get(name)) counts.set(types.get(name)!, (counts.get(types.get(name)!) ?? 0) + 1)
  return [...counts].sort(([, a], [, b]) => b - a)[0]?.[0] ?? own?.types.get(name) ?? 'Text'
}

/** The kind that a property gets with this value: as in other notes that have it, or as before. */
export function typeFor(notes: Summaries, name: string, value: string, row?: ViewRow): PropertyType {
  const own = typeOf(notes, name, row)
  if (own === 'List') return own
  const known = [...notes.values()]
    .filter(({ fields, types }) => fields.get(name) === value && types.get(name) !== 'List')
    .map(({ types }) => types.get(name)!)
  if (known.length) return known.includes(own) ? own : known[0]
  const holds = own === 'Number' ? !isNaN(Number(value)) : own !== 'Checkbox' || /^(true|false)$/.test(value)
  return holds ? own : 'Text'
}

/** Whether this is a value of the note that a view can change. */
export const isProperty = (name: string, { summary, data }: ViewRow, tasks: boolean) =>
  ofNote(name) &&
  !(tasks && (name === 'task' || name === 'done')) &&
  !(name === 'edited' && data.has(name) && !summary.fields.has(name))

/** What a column is called. */
export const columnLabel = (name: string, tasks: boolean) => (tasks && name === 'done' ? 'State' : name)
/** How a view shows a value. */
export const valueLabel = (name: string, value: FilterValue, tasks: boolean) => {
  if (tasks && name === 'done') return String(value) === 'true' ? 'Done' : 'Open'
  const text = plainValue(name, String(value))
  // The name of a note or folder can be a date too, and stays as it is.
  return ofNote(name) ? dateLabel(text) : text
}

/** How many rows there are, such as "9 notes", or "100 of 120 notes" if only some of them show. */
export const countLabel = (total: number, tasks: boolean, shown = total) =>
  `${shown < total ? `${shown} of ` : ''}${total} ${tasks ? 'task' : 'note'}${total === 1 ? '' : 's'}`

/** The names of the properties in these notes, the most common ones first. */
export function namesOf(notes: Summaries) {
  const counts = new Map<string, number>()
  for (const { fields } of notes.values())
    for (const name of fields.keys()) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts].sort(([a, m], [b, n]) => n - m || byName(a, b)).map(([name]) => name)
}

/** The columns that a view of these notes can have. */
export function columnsOf(notes: Summaries, tasks: boolean) {
  const own = new Set([...notes.values()].flatMap(({ fields }) => [...fields.keys()]))
  const sorted = [...own].sort(byName)
  return [...new Set([...(tasks ? ['task', 'done'] : []), 'note', ...sorted, 'edited', 'folder', 'path'])]
}

/**
 * The columns to filter by. A folder is chosen with the notes, and nobody looks for one
 * task, one path or the moment of an edit.
 */
export function filtersOf(notes: Summaries, tasks: boolean) {
  const own = [...notes.values()].some(({ fields }) => fields.has('edited'))
  const left = ['task', 'path', 'folder', ...(own ? [] : ['edited'])]
  return columnsOf(notes, tasks).filter((name) => !left.includes(name))
}

export interface Choice {
  value: FilterValue
  /** How many rows have it. */
  count: number
}

/** The values that these notes or their tasks have in a column. */
export function valuesOf(notes: Summaries, name: string, tasks: boolean): Choice[] {
  const found = new Map<string, Choice>()
  const rows = selectRows({ tasks, filters: new Map(), sort: 'note' }, notes)
  // A tag also stands for those nested in it.
  if (name === 'tags') {
    const tags = rows.flatMap(({ data }, i) =>
      items(data.get(name) ?? '').map((tag) => ({ name: tag, notes: [String(i)] })),
    )
    return groupTags(tags).map((tag) => ({ value: tag.name, count: tag.notes.length }))
  }
  for (const { entry, data } of rows) {
    const text = data.get(name)
    const { fields, types } = notes.get(entry)!
    if (!text || (name === 'edited' && !fields.has(name))) continue
    const type = fields.get(name) === text ? types.get(name) : undefined
    for (const one of type === 'List' ? items(text) : [text]) {
      const choice = found.get(one)
      if (choice) choice.count++
      else found.set(one, { value: filterValue(one, tasks && name === 'done' ? 'Checkbox' : type), count: 1 })
    }
  }
  const compare = orderOf(name, [...found.keys()])
  return [...found].sort(([a], [b]) => compare(a, b)).map(([, choice]) => choice)
}

/** The values of a property that are worth choosing from when it gets another one. */
export function offered(notes: Summaries, name: string, type: PropertyType, tasks = false) {
  if (type === 'Date') return []
  const choices = valuesOf(notes, name, tasks).filter(({ value }) => value !== '')
  // A long list of texts that are all different has nothing to choose from, and neither have
  // numbers, unless they come back, such as those of a rating.
  const used = choices.reduce((sum, { count }) => sum + count, 0)
  const useful = type === 'List' || (type !== 'Number' && choices.length <= 12) || choices.length <= used / 2
  return useful ? choices.map(({ value }) => String(value)) : []
}

// 1.10 can be a version, which the number would not match alone.
function filterValue(text: string, type?: PropertyType): FilterValue {
  if (type === 'Checkbox') return text === 'true'
  return type === 'Number' && String(Number(text)) === text ? Number(text) : text
}

/** The folders that hold notes, also deeper down. */
export function foldersOf(entries: Entry[]) {
  const folders = new Set<string>()
  for (const { kind, deleted, path } of entries) {
    if (kind !== 'note' || deleted) continue
    for (let folder = dirname(path); folder && !folders.has(folder); folder = dirname(folder))
      folders.add(folder)
  }
  return [...folders].sort(byName)
}

interface Known {
  version: string
  tasks: boolean
  tags: boolean
  summary: Promise<Summary>
}
const versionOf = ({ revision, hash }: Entry) => `${revision} ${hash}`

/**
 * What the views in an open note know of the other notes. A view that changes only
 * reads the notes that changed as well. Opening the note again reads all of them, to
 * pick up edits made to them while offline.
 */
export class OtherNotes {
  private readonly known = new Map<string, Known[]>()
  private readonly watchers = new Set<() => void>()

  async read(
    { doc, entries, read }: Pick<EditorProps, 'entries' | 'read'> & { doc: Pick<Entry, 'id'> },
    // Finding the tags in the texts of a large vault takes seconds. Not every view needs them.
    { folder, tasks, tags = true }: Pick<ViewSettings, 'folder' | 'tasks'> & { tags?: boolean },
    signal: AbortSignal,
  ) {
    let missing = 0
    const notes: Summaries = new Map()
    const inside = folder && (entryAt(entries, folder)?.path ?? folder) + '/'
    // Templates and prompts are only for a view of their folder.
    const wanted = entries.filter(
      (e) =>
        e.kind === 'note' &&
        !e.deleted &&
        e.id !== doc.id &&
        (inside ? e.path.startsWith(inside) : !keepsBlanks(e.path)),
    )
    await eachLimited(wanted, async (entry) => {
      signal.throwIfAborted()
      const version = versionOf(entry)
      const others = (this.known.get(entry.id) ?? []).filter((one) => one.version === version)
      let known = others.find((one) => one.tasks === tasks && one.tags === tags)
      if (!known) {
        const summary = read(entry.id).then(({ text }) => summarize(text, tasks, tags))
        known = { version, tasks, tags, summary }
        this.known.set(entry.id, [...others, known])
      }
      try {
        notes.set(entry, await known.summary)
      } catch {
        this.forget(entry.id)
        missing++
      }
    })
    signal.throwIfAborted()
    return { notes, missing }
  }

  /** Runs after a view changed one of the notes, until the signal. */
  watch(run: () => void, signal: AbortSignal) {
    this.watchers.add(run)
    signal.addEventListener('abort', () => this.watchers.delete(run), { once: true })
  }

  /** Reads a note again when it is needed. */
  forget(id: string) {
    this.known.delete(id)
  }

  /** Shows all views a note as it is now. Its entry can stay the same until it was sent. */
  changed(id: string, text?: string) {
    if (text === undefined) this.forget(id)
    for (const known of this.known.get(id) ?? [])
      known.summary = Promise.resolve(summarize(text!, known.tasks, known.tags))
    for (const run of this.watchers) run()
  }
}
