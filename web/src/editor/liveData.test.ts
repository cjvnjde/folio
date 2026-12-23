import { history, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { buffer, BufferText } from './buffer'
import { chartChanges, sampleChart } from './liveChart'
import { LiveData, tableInput, tableValues } from './liveData'
import { markdownSupport } from '../markdown/grammar'

const marker = '<!-- folio:table sales -->'
const table = '| Location | Count |\n| --- | ---: |\n| A\\|B | 12 |\n| **C** |'
const shared = marker + '\n' + table

function note(text: string) {
  return EditorState.create({
    doc: text,
    extensions: [markdownSupport, history(), buffer.init(() => new BufferText(text))],
  })
}

function snapshot(text: string, draft?: Parameters<typeof tableValues>[3]) {
  const { doc } = note(text)
  const result = tableValues(
    doc,
    markdownSupport.language.parser.parse(doc.toString()),
    new Set(['sales']),
    draft,
  )
  return JSON.parse(result.get('sales') ?? 'null')
}

describe('live Markdown tables', () => {
  it('binds the previous or numbered ordinary table without requiring a marker or a numeric column', () => {
    const text = [
      table,
      '```md\n' + table + '\n```',
      '| Task | Status |\n| --- | --- |\n| **Tea** | 🍵 |',
      'More text',
      '```html-embed table=previous\n<p>Here</p>\n```',
    ].join('\n\n')
    const tree = markdownSupport.language.parser.parse(text)
    const node = tree.topNode.lastChild!
    expect(tableInput(tree, node.from, 'previous')).toBe('2')
    expect(tableInput(tree, node.from, '1')).toBe('1')
    const result = tableValues(note(text).doc, tree, new Set(['1', '2']))
    expect(JSON.parse(result.get('2')!)).toEqual({ headers: ['Task', 'Status'], rows: [['**Tea**', '🍵']] })
    expect(JSON.parse(result.get('1')!)).toEqual(snapshot(shared))
  })

  it('reads the same strings as the grid and previews an uncommitted cell', () => {
    expect(snapshot(shared)).toEqual({
      headers: ['Location', 'Count'],
      rows: [
        ['A|B', '12'],
        ['**C**', ''],
      ],
    })
    expect(snapshot(shared, { from: marker.length + 1, row: 1, col: 1, value: '3.5' }).rows[0]).toEqual([
      'A|B',
      '3.5',
    ])
  })

  it('requires a unique marker for named access and ignores quoted and fenced examples', () => {
    for (const text of [
      table,
      marker + '\n\n' + table,
      marker.replace(' sales', '\nsales') + '\n' + table,
      shared + '\n\n' + shared,
      '```md\n' + shared + '\n```',
      shared.replace(/^/gm, '> '),
      shared + 'x'.repeat(64_000),
      marker + '\n' + '| x '.repeat(200) + '|\n' + '|---'.repeat(200) + '|\n' + '| y |\n'.repeat(100),
    ])
      expect(snapshot(text)).toBeNull()
  })

  it('inserts two linked embeds in one undo step without reformatting the table', () => {
    const original = '🌲\r\n\n' + table + '\n\r\nAfter'
    let state = note(original)
    const change = chartChanges(state, state.doc.toString().indexOf('|'))
    expect(change).toBeDefined()
    state = state.update(change!).state
    const result = state.field(buffer).text
    expect(result.startsWith('🌲\r\n\n' + table)).toBe(true)
    expect(result.match(/```html-embed/g)).toHaveLength(2)
    expect(result).toContain("folio.publish('metrics'")
    expect(result).toContain('html-embed table=previous')
    expect(sampleChart(state)).toContain("folio.subscribe('metrics-2'")
    expect(
      undo({
        state,
        dispatch: (tr) => {
          state = tr.state
        },
      }),
    ).toBe(true)
    expect(state.field(buffer).text).toBe(original)
  })

  it('leaves existing table names alone and never inserts a chart for a code example', () => {
    const state = note(shared)
    const result = state.update(chartChanges(state, marker.length + 1)!).state.doc.toString()
    expect(result.match(/folio:table/g)).toHaveLength(1)
    expect(result.startsWith(shared)).toBe(true)
    expect(chartChanges(note('```\n' + table + '\n```'), 4)).toBeUndefined()
  })
})

function receive(port: MessagePort) {
  return new Promise<unknown>((resolve) => {
    port.onmessage = (event) => resolve(event.data)
  })
}

describe('note-local embed messages', () => {
  it('limits each positional subscription to the input declared on that fence', async () => {
    const data = new LiveData({ state: note(table) })
    const ctl = new AbortController()
    const bound = data.connect(ctl.signal, '1')!,
      unbound = data.connect(ctl.signal)!
    try {
      unbound.postMessage(['on', 'table:1'])
      unbound.postMessage(['on', 'table:'])
      expect(await receive(unbound)).toEqual(['table:', 'null'])
      bound.postMessage(['on', 'table:'])
      expect(await receive(bound)).toEqual(['table:', JSON.stringify(snapshot(shared))])
    } finally {
      ctl.abort()
      bound.close()
      unbound.close()
      data.destroy()
    }
  })

  it('does not reuse a table from an earlier revision when the order changes', () => {
    const text = table + '\n\n' + table
    const old = markdownSupport.language.parser.parse(text)
    const current = markdownSupport.language.parser.parse(table)
    expect(tableInput(old, text.length, 'previous')).toBe('2')
    expect(tableInput(current, table.length, 'previous')).toBe('1')
    expect(tableInput(current, 0, 'previous')).toBe('0')
  })

  it('updates a watcher during grid edits, restores on cancel and withdraws a deleted declaration', async () => {
    const view = { state: note(shared) }
    const data = new LiveData(view)
    const frame = new AbortController()
    const port = data.connect(frame.signal)!
    const key = 'table:sales'
    try {
      port.postMessage(['on', key])
      expect(await receive(port)).toEqual([key, JSON.stringify(snapshot(shared))])
      const draft = { from: marker.length + 1, row: 1, col: 1, value: '30' }
      data.previewCell(draft)
      expect(await receive(port)).toEqual([key, JSON.stringify(snapshot(shared, draft))])
      expect(view.state.doc.toString()).toBe(shared)
      data.previewCell()
      expect(await receive(port)).toEqual([key, JSON.stringify(snapshot(shared))])
      view.state = note(table)
      data.update({ docChanged: true })
      expect(await receive(port)).toEqual([key, 'null'])
    } finally {
      frame.abort()
      port.close()
      data.destroy()
    }
  })

  it('replays only the last valid value in this note, including for late subscribers', async () => {
    const first = new LiveData({ state: note(shared) })
    const second = new LiveData({ state: note(shared) })
    const frame = new AbortController()
    const publisher = first.connect(frame.signal)!
    const viewer = first.connect(frame.signal)!
    const other = second.connect(frame.signal)!
    const key = 'channel:choice'
    try {
      publisher.postMessage(['on', key])
      publisher.postMessage(['publish', key, '1'])
      expect(await receive(publisher)).toEqual([key, '1'])
      viewer.postMessage(['on', key])
      expect(await receive(viewer)).toEqual([key, '1'])
      other.postMessage(['on', key])
      other.postMessage(['publish', key, '2'])
      expect(await receive(other)).toEqual([key, '2'])
      viewer.postMessage(['off', key])
      viewer.postMessage(['publish', key, '3'])
      expect(await receive(publisher)).toEqual([key, '3'])
      for (const value of ['3', 'invalid', JSON.stringify('x'.repeat(16_384)), 42]) {
        publisher.postMessage(['publish', key, value])
      }
      publisher.postMessage(['on', 'table:sales'])
      publisher.postMessage(['publish', 'table:sales', '"fake"'])
      publisher.postMessage(['publish', key, '4'])
      expect(await receive(publisher)).toEqual([key, '4'])
      viewer.postMessage(['on', key])
      expect(await receive(viewer)).toEqual([key, '4'])
      frame.abort()
      expect(first.connect(frame.signal)).toBeUndefined()
    } finally {
      for (const port of [viewer, publisher, other]) port.close()
      first.destroy()
      second.destroy()
    }
  })
})
