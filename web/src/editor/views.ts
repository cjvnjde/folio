import { parseDocument } from 'yaml'
import { relative } from '../vault/paths'
import { properties } from '../markdown/properties'
import { eachLimited } from '../lib/eachLimited'
import type { Entry } from '../api'
import type { EditorProps } from './types'
import { markdownSupport } from '../markdown/grammar'

type Row = Map<string, string>
type Summary = { fields: Row; lists: Set<string>; tasks: Row[] }

export function definition(source: string) {
  const doc = parseDocument(source, { logLevel: 'silent' })
  const cfg = doc.toJS({ mapAsMap: true, maxAliasCount: 0 })
  const invalid = new Error(
    'Check the folio-view YAML. Use source, layout, folder, columns, filters, sort or limit.',
  )
  if (
    doc.errors.length ||
    !(cfg instanceof Map) ||
    [...cfg.keys()].some(
      (key) => !['source', 'layout', 'folder', 'columns', 'filters', 'sort', 'limit'].includes(key),
    )
  )
    throw invalid
  const sourceType = cfg.get('source') ?? 'notes'
  const layout = cfg.get('layout') ?? 'table'
  const tasks = sourceType === 'tasks'
  const columns = cfg.get('columns') ?? (tasks ? ['task', 'note', 'done'] : ['note', 'status', 'tags'])
  const filters = cfg.get('filters') ?? new Map()
  const sort = cfg.get('sort') ?? 'note'
  const folder = cfg.get('folder') ?? ''
  const limit = cfg.get('limit') ?? 100
  if (
    !['tasks', 'notes'].includes(sourceType) ||
    !['list', 'table'].includes(layout) ||
    !Array.isArray(columns) ||
    !columns.length ||
    columns.length > 20 ||
    !columns.every((v) => typeof v === 'string' && v.length) ||
    !(filters instanceof Map) ||
    [...filters].some(
      ([k, v]) => typeof k !== 'string' || !['boolean', 'string', 'number'].includes(typeof v),
    ) ||
    typeof folder !== 'string' ||
    typeof sort !== 'string' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 500
  )
    throw invalid
  return {
    tasks,
    layout,
    columns: columns as string[],
    filters: filters as Map<string, unknown>,
    folder: folder.replace(/^\/+|\/+$/g, ''),
    sort,
    limit,
  }
}

export function summarize(text: string, includeTasks: boolean): Summary {
  const header = properties(text).fields
  const fields = new Map(header.map((f) => [f.name, f.value]))
  const lists = new Set(header.filter((f) => f.type === 'List').map((f) => f.name))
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
  return { fields, lists, tasks }
}

export function selectRows(config: ReturnType<typeof definition>, notes: Map<Entry, Summary>) {
  const rows: { entry: Entry; data: Row }[] = []
  for (const [entry, { fields, lists, tasks }] of notes) {
    for (const task of config.tasks ? tasks : [new Map()]) {
      const data: Row = new Map([...fields, ...task])
      data.set('note', entry.path.split('/').at(-1)!.replace(/\.md$/i, ''))
      data.set('path', entry.path)
      data.set('folder', entry.path.slice(0, Math.max(0, entry.path.lastIndexOf('/'))))
      if (
        [...config.filters].every(([key, v]) => {
          const value = data.get(key)
          return (
            value !== undefined &&
            (value === String(v) ||
              (typeof v === 'number' && !!value && Number(value) === v) ||
              (lists.has(key) && fields.get(key) === value && value.split(', ').includes(String(v))))
          )
        })
      )
        rows.push({ entry, data })
    }
  }
  const desc = config.sort.startsWith('-')
  const key = desc ? config.sort.slice(1) : config.sort
  const compare = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  return rows.sort(
    (a, b) =>
      (desc ? -1 : 1) * compare.compare(a.data.get(key) ?? '', b.data.get(key) ?? '') ||
      compare.compare(a.entry.path, b.entry.path),
  )
}

// Share lookups within one dashboard. Reopening it must pick up edits
// made to other notes while offline, even if the catalog hasn't changed.
const cache = new WeakMap<
  EditorProps['doc'],
  { entries: Entry[]; summaries: Map<string, Promise<Summary>> }
>()
export async function renderView(
  host: HTMLElement,
  source: string,
  props: Pick<EditorProps, 'doc' | 'entries' | 'read' | 'onLink'>,
  signal: AbortSignal,
) {
  const cfg = definition(source)
  const entries = props.entries.filter(
    (e) =>
      e.kind === 'note' &&
      !e.deleted &&
      e.id !== props.doc.id &&
      (!cfg.folder || e.path.startsWith(cfg.folder + '/')),
  )
  let missing = 0
  const notes = new Map<Entry, Summary>()
  const cached = cache.get(props.doc)
  const summaries = cached?.entries === props.entries ? cached.summaries : new Map<string, Promise<Summary>>()
  cache.set(props.doc, { entries: props.entries, summaries })
  host.textContent = 'Reading notes…'
  await eachLimited(entries, async (entry) => {
    signal.throwIfAborted()
    const key = entry.id + (cfg.tasks ? ':tasks' : '')
    let item = summaries.get(key)
    if (!item) {
      item = props.read(entry.id).then((doc) => summarize(doc.text, cfg.tasks))
      summaries.set(key, item)
    }
    try {
      notes.set(entry, await item)
    } catch {
      summaries.delete(key)
      missing++
    }
  })
  signal.throwIfAborted()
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
      th.textContent = cfg.tasks && name === 'done' ? 'State' : name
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
      const text = cfg.tasks && key === 'done' ? (value === 'true' ? 'Done' : 'Open') : value || '—'
      if (key === 'note' || key === 'task' || key === 'path' || (!index && !cfg.columns.includes('note'))) {
        const a = document.createElement('button')
        a.type = 'button'
        a.className = 'fr-link'
        a.dataset.noteTarget = relative(props.doc.path, entry.path)
        a.onclick = () => props.onLink(a.dataset.noteTarget!, false, props.doc.path)
        a.textContent = text
        cell.append(a)
      } else cell.textContent = text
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
