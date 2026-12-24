import dayjs from 'dayjs'
import { editTime } from '../vault/dates'
import { byName, keepsBlanks } from '../vault/noteFolders'
import { relative, dirname } from '../vault/paths'
import { noteTags } from '../markdown/noteTags'
import { properties, type PropertyType } from '../markdown/properties'
import { groupTags, hasTag } from '../markdown/tags'
import { eachLimited } from '../lib/eachLimited'
import type { Entry } from '../api'
import type { EditorProps } from './types'
import { markdownSupport } from '../markdown/grammar'
import { readSettings, type FilterValue, type ViewSettings } from './viewSettings'

type Row = Map<string, string>
interface Summary {
  fields: Row
  types: Map<string, PropertyType>
  tasks: Row[]
}
export type Summaries = Map<Entry, Summary>

const items = (value: string) => value.split(', ')

export function summarize(text: string, includeTasks: boolean, includeTags = true): Summary {
  const header = properties(text).fields
  const fields = new Map(header.map((f) => [f.name, f.value]))
  const types = new Map(header.map((f) => [f.name, f.type]))
  // Those in the text count as much as those in the property.
  const tags = includeTags ? noteTags(text).map(({ name }) => name) : []
  const listed = types.get('tags') === 'List' ? items(fields.get('tags')!) : []
  const all = [...listed.map((tag) => tag.replace(/^#/, '')), ...tags].filter(Boolean)
  if (all.length) {
    fields.set('tags', [...new Map(all.map((tag) => [tag.toLowerCase(), tag])).values()].join(', '))
    types.set('tags', 'List')
  }
  const tasks: Row[] = []
  if (includeTasks && text.includes('[')) {
    markdownSupport.language.parser.parse(text).iterate({
      enter(node) {
        if (node.name !== 'TaskMarker' && node.name !== 'TaskShorthand') return
        const label = text
          .slice(node.to, node.to + 512)
          .split(/[\r\n]/, 1)[0]
          .trim()
        tasks.push(
          new Map([
            ['task', label],
            ['done', String(/x/i.test(text.slice(node.from, node.to)))],
          ]),
        )
      },
    })
  }
  return { fields, types, tasks }
}

export function selectRows(config: Pick<ViewSettings, 'tasks' | 'filters' | 'sort'>, notes: Summaries) {
  const rows: { entry: Entry; data: Row }[] = []
  for (const [entry, { fields, types, tasks }] of notes) {
    for (const task of config.tasks ? tasks : [new Map()]) {
      const data: Row = new Map([...fields, ...task])
      data.set('note', entry.path.split('/').at(-1)!.replace(/\.md$/i, ''))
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
              (key === 'tags' && items(value).some((tag) => hasTag(tag, String(v).replace(/^#/, '')))) ||
              (typeof v === 'number' && !!value && Number(value) === v) ||
              (types.get(key) === 'List' && fields.get(key) === value && items(value).includes(String(v))))
          )
        })
      )
        rows.push({ entry, data })
    }
  }
  const desc = config.sort.startsWith('-')
  const key = desc ? config.sort.slice(1) : config.sort
  return rows.sort(
    (a, b) =>
      (desc ? -1 : 1) * byName(a.data.get(key) ?? '', b.data.get(key) ?? '') ||
      byName(a.entry.path, b.entry.path),
  )
}

/** What a column is called. */
export const columnLabel = (name: string, tasks: boolean) => (tasks && name === 'done' ? 'State' : name)
/** How a view shows a value. */
export const valueLabel = (name: string, value: FilterValue, tasks: boolean) => {
  if (tasks && name === 'done') return String(value) === 'true' ? 'Done' : 'Open'
  // The day of an edit, written like the dates in properties.
  if (name === 'edited' && /T.*Z$/.test(String(value))) return dayjs(String(value)).format('YYYY-MM-DD')
  return String(value)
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
  return [...found].sort(([a], [b]) => byName(a, b)).map(([, choice]) => choice)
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

/**
 * What the views in an open note know of the other notes. A view that changes only
 * reads the notes that changed as well. Opening the note again reads all of them, to
 * pick up edits made to them while offline.
 */
export class OtherNotes {
  private readonly known = new Map<string, { version: string; summary: Promise<Summary> }>()

  async read(
    { doc, entries, read }: Pick<EditorProps, 'doc' | 'entries' | 'read'>,
    // Finding the tags in the texts of a large vault takes seconds. Not every view needs them.
    { folder, tasks, tags = true }: Pick<ViewSettings, 'folder' | 'tasks'> & { tags?: boolean },
    signal: AbortSignal,
  ) {
    let missing = 0
    const notes: Summaries = new Map()
    // Templates and prompts are only for a view of their folder.
    const wanted = entries.filter(
      (e) =>
        e.kind === 'note' &&
        !e.deleted &&
        e.id !== doc.id &&
        (folder ? e.path.startsWith(folder + '/') : !keepsBlanks(e.path)),
    )
    await eachLimited(wanted, async (entry) => {
      signal.throwIfAborted()
      const key = entry.id + (tasks ? ':tasks' : '') + (tags ? ':tags' : '')
      const version = `${entry.revision} ${entry.hash}`
      let known = this.known.get(key)
      if (known?.version !== version) {
        known = { version, summary: read(entry.id).then(({ text }) => summarize(text, tasks, tags)) }
        this.known.set(key, known)
      }
      try {
        notes.set(entry, await known.summary)
      } catch {
        this.known.delete(key)
        missing++
      }
    })
    signal.throwIfAborted()
    return { notes, missing }
  }
}

// The last drawing that was started in an element. It takes over from the others.
const latest = new WeakMap<HTMLElement, symbol>()

/** Draws a view, in place of the one that the element shows. */
export async function renderView(
  host: HTMLElement,
  source: string,
  props: Pick<EditorProps, 'doc' | 'entries' | 'read' | 'onLink'>,
  signal: AbortSignal,
  others = new OtherNotes(),
) {
  const drawing = Symbol('drawing')
  latest.set(host, drawing)
  const cfg = readSettings(source)
  if (!host.querySelector('.view-rows')) host.textContent = 'Reading notes…'
  const tags = [...cfg.columns, ...cfg.filters.keys(), cfg.sort.replace(/^-/, '')].includes('tags')
  const { notes, missing } = await others.read(props, { ...cfg, tags }, signal)
  if (latest.get(host) !== drawing) return
  const rows = selectRows(cfg, notes)
  const list = cfg.layout === 'list'
  const container = document.createElement(list ? 'ul' : 'table')
  container.className = 'view-rows'
  if (!list) {
    const head = document.createElement('thead')
    const tr = document.createElement('tr')
    for (const name of cfg.columns) {
      const th = document.createElement('th')
      th.scope = 'col'
      th.textContent = columnLabel(name, cfg.tasks)
      tr.append(th)
    }
    head.append(tr)
    container.append(head)
  }
  const body = list ? container : document.createElement('tbody')
  if (!list) container.append(body)
  for (const { data, entry } of rows.slice(0, cfg.limit)) {
    const row = document.createElement(list ? 'li' : 'tr')
    for (const [index, key] of cfg.columns.entries()) {
      const cell = document.createElement(list ? 'span' : 'td')
      const value = data.get(key)
      const text = value ? valueLabel(key, value, cfg.tasks) : '—'
      if (key === 'note' || key === 'task' || key === 'path' || (!index && !cfg.columns.includes('note'))) {
        const a = document.createElement('button')
        a.type = 'button'
        a.className = 'fr-link'
        a.dataset.noteTarget = relative(props.doc.path, entry.path)
        a.onclick = () => props.onLink(a.dataset.noteTarget!, false, props.doc.path)
        a.textContent = text
        cell.append(a)
      } else cell.textContent = text
      if (/^\d{4}-\d\d-\d\d$/.test(text)) cell.className = 'view-day'
      row.append(cell)
    }
    body.append(row)
  }
  const summary = document.createElement('small')
  const noun = cfg.tasks ? 'task' : 'note'
  summary.textContent = rows.length
    ? (rows.length > cfg.limit ? cfg.limit + ' of ' : '') +
      rows.length +
      ' ' +
      noun +
      (rows.length === 1 ? '' : 's')
    : 'No matching ' + noun + 's'
  if (missing) summary.textContent += ' · ' + missing + ' unavailable on this device'
  host.replaceChildren(container, summary)
}
