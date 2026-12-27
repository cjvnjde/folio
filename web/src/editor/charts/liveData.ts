import { ensureSyntaxTree } from '@codemirror/language'
import type { Text } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { ChartTable } from './chartData'
import { cellValue, parseTable } from '../tables/tableModel'

const declaration = /^<!--[ \t]*folio:table[ \t]+([a-zA-Z][\w-]{0,63})[ \t]*-->$/
export const maxTableCells = 16_000

// Only an adjacent declaration at the document root shares a table by name.
// Never scan rendered HTML, nested projections, or examples in code fences.
export function namedTable(doc: Text, node: SyntaxNode | null) {
  const marker = node?.prevSibling
  if (
    node?.name !== 'Table' ||
    node.parent?.name !== 'Document' ||
    marker?.name !== 'CommentBlock' ||
    marker.to - marker.from > 128 ||
    doc.lineAt(node.from).number !== doc.lineAt(marker.to).number + 1
  )
    return
  return declaration.exec(doc.sliceString(marker.from, marker.to))?.[1]
}

/** Where a table begins, with the line that names it. */
export function tableStart(doc: Text, tree: Tree, from: number) {
  const table = tablesIn(tree).find((one) => one.from === from)
  return table && namedTable(doc, table) ? table.prevSibling!.from : from
}

// Reuse the document order while the user scrolls or changes selection.
// Position and subscription lookups must agree about which blocks count.
const indexes = new WeakMap<Tree, SyntaxNode[]>()
function tablesIn(tree: Tree) {
  let tables = indexes.get(tree)
  if (!tables) {
    tables = tree.topNode.getChildren('Table')
    indexes.set(tree, tables)
  }
  return tables
}

// The fence declares its own input. A script cannot request other ordinals.
export function tableInput(tree: Tree, from: number, reference?: string) {
  if (reference?.toLowerCase() !== 'previous') return reference
  return String(tablesIn(tree).findLastIndex((table) => table.from < from) + 1)
}

/** The table of a chart: the chosen one, or the last one above it, or else the first one below. */
export function chartTable(tree: Tree, from: number, chosen: string) {
  return chosen || String(Math.max(1, tablesIn(tree).findLastIndex((table) => table.from < from) + 1))
}

interface Draft {
  from: number
  row: number
  col: number
  value: string
}

/** The cells of tables by number or name, as JSON. A table that is too large has no text. */
export function tableValues(doc: Text, tree: Tree, wanted: Set<string>, draft?: Draft) {
  const sources = new Map<string, SyntaxNode | null>()
  for (const [index, node] of tablesIn(tree).entries()) {
    const position = String(index + 1)
    if (wanted.has(position)) sources.set(position, node)
    const name = namedTable(doc, node)
    if (name && wanted.has(name)) sources.set(name, sources.has(name) ? null : node)
  }
  const result = new Map<string, string | undefined>()
  for (const [name, node] of sources) {
    if (!node) continue
    const isLong = node.to - node.from > 64_000 || (draft?.from === node.from && draft.value.length > 64_000)
    const model = isLong ? undefined : parseTable(doc.sliceString(node.from, node.to))
    if (!model && !isLong) continue
    // A ragged source can otherwise expand to a huge rectangle.
    if (!model || model.rows.length * model.rules.length > maxTableCells) {
      result.set(name, undefined)
      continue
    }
    const [headers, ...rows] = model.rows.map((row, r) =>
      model.rules.map((_, c) =>
        draft?.from === node.from && draft.row === r && draft.col === c ? draft.value : cellValue(row, c),
      ),
    )
    result.set(name, JSON.stringify({ headers, rows }))
  }
  return result
}

/** What a chart gets of these tables, as JSON. */
export const tableOfChart = (tables: ReturnType<typeof tableValues>, name: string) =>
  tables.get(name) ?? JSON.stringify(tables.has(name) ? 'large' : null)

interface Client {
  port: MessagePort
  input?: string
  watching: Map<string, string | undefined>
}

/** A chart in the note, and what it knows of its table. */
interface Follower {
  where: () => { from: number; table: string }
  changed: (table: ChartTable) => void
  known?: string
}

function tableReference(client: Client, key: string) {
  return key === 'table:' ? (client.input ?? '') : key.slice('table:'.length)
}

// One instance per mounted note. The only inbound operations are subscriptions
// and bounded, transient channel values. No window message or document writes.
export class LiveData {
  private clients = new Set<Client>()
  private followers = new Set<Follower>()
  private channels = new Map<string, string>()
  private timer?: ReturnType<typeof setTimeout>
  private draft?: Draft
  private stopped = false

  constructor(private view: Pick<EditorView, 'state'>) {}

  connect(signal: AbortSignal, input?: string) {
    if (signal.aborted || this.stopped) return
    const { port1: port, port2 } = new MessageChannel()
    const client: Client = { port, input, watching: new Map() }
    this.clients.add(client)
    const disconnect = () => {
      port.close()
      this.clients.delete(client)
    }
    signal.addEventListener('abort', disconnect, { once: true })
    port.onmessage = ({ data }) => {
      if (!this.clients.has(client) || !Array.isArray(data)) return
      const [op, key, value] = data
      if (
        typeof key !== 'string' ||
        (key !== 'table:' && !/^(?:table|channel):[a-zA-Z][\w-]{0,63}$/.test(key))
      )
        return
      if (op === 'off') client.watching.delete(key)
      if (op === 'on' && !client.watching.has(key) && client.watching.size < 64) {
        client.watching.set(key, undefined)
        if (key.startsWith('table:')) this.schedule()
        else if (this.channels.has(key)) port.postMessage([key, this.channels.get(key)])
      }
      if (
        op !== 'publish' ||
        !key.startsWith('channel:') ||
        typeof value !== 'string' ||
        value.length > 16_384 ||
        this.channels.get(key) === value ||
        (this.channels.size >= 64 && !this.channels.has(key))
      )
        return
      try {
        JSON.parse(value)
      } catch {
        return
      }
      this.channels.set(key, value)
      for (const c of this.clients) if (c.watching.has(key)) c.port.postMessage([key, value])
    }
    return port2
  }

  /** Tells a chart what its table has, soon and then after each change, until the signal. */
  follow(where: Follower['where'], changed: Follower['changed'], signal: AbortSignal) {
    if (signal.aborted || this.stopped) return
    const follower: Follower = { where, changed }
    this.followers.add(follower)
    signal.addEventListener('abort', () => this.followers.delete(follower), { once: true })
    this.schedule()
  }

  update(update: Pick<ViewUpdate, 'docChanged'>) {
    if (update.docChanged) {
      this.draft = undefined
      this.schedule()
    }
  }

  // Table editors commit on blur. Preview the active cell without changing
  // the source, revision history or undo stack. Escape restores the snapshot.
  previewCell(draft?: Draft) {
    this.draft = draft
    this.schedule()
  }

  private schedule() {
    if (this.stopped || this.timer !== undefined || !(this.clients.size || this.followers.size)) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const wanted = new Set<string>()
      const { state } = this.view
      const { followers } = this
      for (const c of this.clients)
        for (const key of c.watching.keys()) if (key.startsWith('table:')) wanted.add(tableReference(c, key))
      if (!wanted.size && !followers.size) return
      // Finish parsing offscreen tables in short slices, outside the edit.
      const tree = ensureSyntaxTree(state, state.doc.length, 6)
      if (!tree) return this.schedule()
      const charts = [...followers].map((follower) => {
        const { from, table } = follower.where()
        const name = chartTable(tree, from, table)
        wanted.add(name)
        return { follower, name }
      })
      const tables = tableValues(state.doc, tree, wanted, this.draft)
      for (const client of this.clients) {
        for (const [key, previous] of client.watching) {
          if (!key.startsWith('table:')) continue
          const value = tables.get(tableReference(client, key)) ?? 'null'
          if (previous === value) continue
          client.watching.set(key, value)
          client.port.postMessage([key, value])
        }
      }
      for (const { follower, name } of charts) {
        const value = tableOfChart(tables, name)
        if (follower.known === value || !followers.has(follower)) continue
        follower.known = value
        follower.changed(JSON.parse(value) as ChartTable)
      }
    }, 32)
  }

  destroy() {
    this.stopped = true
    clearTimeout(this.timer)
    for (const client of this.clients) client.port.close()
    this.clients.clear()
    this.followers.clear()
    this.channels.clear()
  }
}

export const liveData = ViewPlugin.fromClass(LiveData)
