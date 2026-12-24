import { isMap, isScalar, isSeq, parseDocument, visit } from 'yaml'
import type { Pair } from 'yaml'
import { inlineYAML } from '../markdown/yaml'
import { applyChanges, inOrder, type Change } from './textChanges'

// The settings of a dynamic view are YAML in the note. The toolbar of a view
// changes them there, and leaves everything else in the YAML as it was written.

export type FilterValue = string | number | boolean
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

/** Writes settings into the note of a view, so that it stays as it is shown. */
export type KeepSettings = (settings: Partial<ViewSettings>) => void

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

const isPlain = (value: unknown): value is FilterValue =>
  ['string', 'number', 'boolean'].includes(typeof value)

function parse(text: string) {
  const doc = parseDocument(text, { logLevel: 'silent', prettyErrors: false })
  const [error] = doc.errors
  if (!error) return doc
  const line = text.slice(0, error.pos[0]).split('\n').length
  const bracket = /end with a ([\]}])$/.exec(error.message)?.[1]
  const reason = bracket
    ? `Add the missing “${bracket}”`
    : error.code === 'DUPLICATE_KEY'
      ? 'This setting is there twice'
      : error.message
  throw new Error(`Line ${line} is not valid YAML. ${reason}.`)
}

/** Reads the YAML of a view. The error of one that can't be drawn says what to correct. */
export function readSettings(text: string): ViewSettings {
  const doc = parse(text)
  visit(doc, {
    Alias(_, { source }) {
      throw new Error(`Write out what “*${source}” stands for.`)
    },
  })
  const found: unknown = doc.toJS({ mapAsMap: true, maxAliasCount: 0 })
  if (!(found instanceof Map)) throw new Error('Write one setting on each line, such as “source: notes”.')
  const unknown = [...found.keys()].map((key) => String(key)).find((key) => !names.includes(key))
  if (unknown !== undefined)
    throw new Error(`“${unknown}” is not a setting. Use ${names.slice(0, -1).join(', ')} or ${names.at(-1)}.`)

  const source: unknown = found.get('source') ?? 'notes'
  if (source !== 'notes' && source !== 'tasks') throw new Error('“source” is notes or tasks.')
  const written: unknown = found.get('layout') ?? 'table'
  const layout = layouts.find((one) => one === written)
  if (!layout) throw new Error(`“layout” is ${layouts.slice(0, -1).join(', ')} or ${layouts.at(-1)}.`)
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
export const orderOf = (values: string[], last: number, { order, hidden }: ViewSettings) => [
  ...(values.length <= 20 ? values : values.slice(0, Math.max(last + 1, order.length))),
  ...order.filter((value) => hidden.includes(value)),
]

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

interface Span {
  from: number
  to: number
}
type Written = FilterValue | string[] | Record<string, FilterValue>

const unusual = () => new Error('This view can only be changed in its source.')

function spanOf(node: unknown): Span {
  if (!isScalar(node) || !node.range) throw unusual()
  return { from: node.range[0], to: node.range[1] }
}

/** Collects the changes that a view needs in its YAML. */
class Editing {
  readonly changes: Change[] = []
  private readonly newline: string
  private readonly pairs: Pair[]

  constructor(private readonly text: string) {
    this.newline = /\r?\n/.exec(text)?.[0] ?? '\n'
    const { contents } = parse(text)
    if (!isMap(contents) || contents.flow) throw unusual()
    this.pairs = contents.items
    visit(contents, {
      Node(_, node) {
        if (node.tag || ('anchor' in node && node.anchor)) throw unusual()
        if (isScalar(node) && node.type?.startsWith('BLOCK')) throw unusual()
      },
    })
    for (const { key } of this.pairs) if (this.lead(spanOf(key).from).trim()) throw unusual()
  }

  private lineStart(at: number) {
    return this.text.lastIndexOf('\n', at - 1) + 1
  }
  // Where a line ends, without its line break.
  private lineEnd(at: number) {
    const [line] = /^[^\r\n]*/.exec(this.text.slice(at))!
    return at + line.length
  }
  // What is on the line in front of this place.
  private lead(at: number) {
    return this.text.slice(this.lineStart(at), at)
  }
  private put(from: number, to: number, insert: string) {
    if (this.text.slice(from, to) !== insert) this.changes.push({ from, to, insert })
  }
  // The line break in front goes too, or the one after the first line.
  private removeLines({ from, to }: Span) {
    const start = this.lineStart(from),
      end = this.lineEnd(to)
    if (start) this.put(start - this.newline.length, end, '')
    else this.put(start, Math.min(this.text.length, end + this.newline.length), '')
  }
  private find(name: string) {
    return this.pairs.find(({ key }) => isScalar(key) && key.value === name)
  }
  has(name: string) {
    return !!this.find(name)
  }

  /** Writes a setting in place of the value it has, or on a new line at the end. */
  set(name: string, value: Written) {
    const pair = this.find(name)
    const text = inlineYAML(value)
    if (!pair) {
      const end = this.text.trimEnd().length
      const indent = this.lead(spanOf(this.pairs[0].key).from)
      return this.put(end, end, `${this.newline}${indent}${name}: ${text}`)
    }
    const { key, value: node } = pair
    if ((isMap(node) || isSeq(node)) && node.flow && node.range)
      return this.put(node.range[0], node.range[1], text)
    const { from, to } = spanOf(node)
    if (from < to) return this.put(from, to, text)
    // There is no value yet, but there can be a comment.
    const colon = this.text.indexOf(':', spanOf(key).to) + 1
    this.put(colon, colon, ' ' + text)
  }

  /** Takes a setting away. The YAML needs at least one, so the only one is emptied. */
  remove(name: string, empty: '' | [] | Record<string, never>) {
    const pair = this.find(name)
    if (!pair) return
    if (this.pairs.length === 1) return this.set(name, empty)
    const { key, value } = pair
    const last = isMap(value) ? value.items.at(-1)?.value : isSeq(value) ? value.items.at(-1) : value
    const flow = (isMap(value) || isSeq(value)) && value.flow
    this.removeLines({ from: spanOf(key).from, to: flow ? value.range![1] : spanOf(last).to })
  }

  // Takes some items out of a list or a map, and gives the ones that stay.
  private take(items: Span[], goes: (index: number) => boolean, flow: boolean) {
    const last = items.findLastIndex((_, i) => !goes(i))
    items.forEach((item, i) => {
      if (!goes(i)) return
      if (!flow) this.removeLines(item)
      // Each one goes with the comma after it. The last ones take the one in front.
      else if (i < last) this.put(item.from, items[i + 1].from, '')
      else if (i === last + 1) this.put(items[last].to, items.at(-1)!.to, '')
    })
    return items.filter((_, i) => !goes(i))
  }
  private append({ from, to }: Span, texts: string[], flow: boolean) {
    const at = flow ? to : this.lineEnd(to)
    const lead = flow ? ', ' : this.newline + this.lead(from)
    this.put(at, at, texts.map((text) => lead + text).join(''))
  }

  /** Writes a list. What was in it already keeps its quotes, and its comment. */
  list(name: string, wanted: string[]) {
    if (!wanted.length) return this.remove(name, [])
    const node = this.find(name)?.value
    if (!isSeq(node) || !node.items.length) return this.set(name, wanted)
    const flow = !!node.flow
    const items = node.items.map((item) => {
      const { from, to } = spanOf(item)
      if (flow) return { from, to, item }
      if (!/^[ \t]*-[ \t]+$/.test(this.lead(from))) throw unusual()
      return { from, to: from + this.text.slice(from, this.lineEnd(to)).trimEnd().length, item }
    })
    const left = [...items]
    const texts = wanted.map((one) => {
      const at = left.findIndex(
        ({ item }) => isScalar<FilterValue | null>(item) && String(item.value ?? '') === one,
      )
      if (at < 0) return inlineYAML(one)
      const [{ from, to }] = left.splice(at, 1)
      return this.text.slice(from, to)
    })
    const gone = new Set(left.slice(0, Math.max(0, items.length - wanted.length)))
    // The texts go into the places that stay, in their order.
    const places = this.take(items, (i) => gone.has(items[i]), flow)
    places.forEach(({ from, to }, i) => this.put(from, to, texts[i]))
    this.append(places.at(-1)!, texts.slice(places.length), flow)
  }

  /** Writes a map. What stays the same in it is left alone. */
  map(name: string, wanted: Map<string, FilterValue>) {
    if (!wanted.size) return this.remove(name, {})
    const node = this.find(name)?.value
    const nameOf = ({ key }: Pair) => (isScalar(key) ? String(key.value) : '')
    if (!isMap(node) || !node.items.some((item) => wanted.has(nameOf(item))))
      return this.set(name, Object.fromEntries(wanted))
    const { items } = node
    const flow = !!node.flow
    const spans = items.map(({ key, value }) => ({ from: spanOf(key).from, to: spanOf(value).to }))
    if (!flow && spans.some(({ from }) => this.lead(from).trim())) throw unusual()
    const places = this.take(spans, (i) => !wanted.has(nameOf(items[i])), flow)
    const added = new Map(wanted)
    for (const item of items) {
      const value = wanted.get(nameOf(item))
      added.delete(nameOf(item))
      if (value === undefined || (isScalar(item.value) && item.value.value === value)) continue
      const { from, to } = spanOf(item.value)
      this.put(from, to, inlineYAML(value))
    }
    const texts = [...added].map(([one, value]) => inlineYAML({ [one]: value }).slice(1, -1))
    this.append(places.at(-1)!, texts, flow)
  }
}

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
  const editing = new Editing(text)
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
    new Editing(text)
    return { settings, message: '' }
  } catch (error) {
    return { settings: null, message: (error as Error).message }
  }
}
