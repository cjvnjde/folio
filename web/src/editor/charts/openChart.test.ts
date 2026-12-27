// @vitest-environment jsdom
import { act } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { insertBlock } from '../insert/insert'
import { liveData } from './liveData'
import { chartTable } from './newChart'
import { editView } from '../render/openView'
import { openView } from '../text/presentation'
import { setView } from '../text/reveal'
import { openNote, settled } from '../testing/testNote'

const table = '| Month | Food | Travel |\n| --- | --- | --- |\n| May | €40 | €30 |\n| June | €50 | €10 |'
const block = (yaml: string) => '```folio-chart\n' + yaml + '\n```'

async function open(text: string) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const run = (action: () => unknown) =>
    act(async () => {
      action()
      await settled()
      // The table answers a moment after an edit.
      await new Promise((resolve) => setTimeout(resolve, 60))
      await settled()
    })
  let note!: Awaited<ReturnType<typeof openNote>>
  await run(async () => (note = await openNote(text)))
  const { view } = note
  onTestFinished(async () => {
    await run(() => view.dispatch({ effects: setView.of(null) }))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false)
  })
  const buttons = () => [...document.querySelectorAll<HTMLElement>('.view-tools button, .view-menu button')]
  const named = (name: string) =>
    buttons().find((one) => one.ariaLabel === name || one.textContent.trim() === name)
  return {
    view,
    do: run,
    text: () => view.state.doc.toString(),
    isOpen: () => !!view.state.facet(openView),
    /** What the chart says that it shows, or its mistake. */
    shown: () =>
      document.querySelector('.chart-stage')?.getAttribute('aria-label') ??
      document.querySelector('.fr-chart .fr-error')?.textContent,
    openTools: () =>
      run(() => {
        const from = view.state.doc.toString().indexOf('```folio-chart')
        editView(view, { from, to: view.state.doc.toString().indexOf('\n```', from) + 4 })
      }),
    has: (name: string) => !!named(name),
    press: (name: string) => {
      const button = named(name)
      if (!button) throw new Error('No button “' + name + '”')
      return run(() => button.click())
    },
  }
}

describe('a chart in a note', () => {
  it('shows the table above it, and follows a cell while someone types in it', async () => {
    const note = await open(table + '\n\n' + block('type: column'))
    expect(note.shown()).toBe('Column chart of Food by Month. May €40; June €50')
    expect(document.querySelector('.chart-stage svg')).not.toBeNull()
    await note.do(() => note.view.plugin(liveData)!.previewCell({ from: 0, row: 1, col: 1, value: '€7' }))
    expect(note.shown()).toContain('May €7')
    await note.do(() => note.view.plugin(liveData)!.previewCell())
    expect(note.shown()).toContain('May €40')
    const at = note.text().indexOf('€50')
    await note.do(() => note.view.dispatch({ changes: { from: at, to: at + 3, insert: '€60' } }))
    expect(note.shown()).toContain('June €60')
  })

  it('uses the table below it if none is above, or the one with a name', async () => {
    const other = '<!-- folio:table visits -->\n| Day | Visits |\n| --- | --- |\n| Mon | 3 |'
    const note = await open([block('type: bar'), table, other].join('\n\n'))
    expect(note.shown()).toContain('Food by Month')
    await note.do(() =>
      note.view.dispatch({ changes: { from: 24, insert: '\ntable: visits' }, selection: { anchor: 0 } }),
    )
    expect(note.shown()).toBe('Bar chart of Visits by Day. Mon 3')
  })

  it('says that a table is too large', async () => {
    const rows = '\n| July | €20 | €20 |'.repeat(4000)
    const note = await open(block('type: column') + '\n\n' + table + rows)
    expect(note.shown()).toBe('This table is too large for a chart.')
    await note.openTools()
    await note.press('Labels')
    expect(document.querySelector('.view-menu')!.textContent).toBe('This table is too large for a chart.')
  })

  it('says what is wrong, and goes on once it is right', async () => {
    const note = await open(block('type: column'))
    expect(note.shown()).toContain('Add a table to this note')
    await note.do(() => note.view.dispatch({ changes: { from: 0, insert: table + '\n\n' } }))
    expect(note.shown()).toContain('Food by Month')
    const at = note.text().indexOf('| Food')
    await note.do(() =>
      note.view.dispatch({
        changes: { from: note.text().indexOf('column') + 6, insert: '\nvalues: Food' },
      }),
    )
    await note.do(() => note.view.dispatch({ changes: { from: at + 2, to: at + 6, insert: 'Meals' } }))
    expect(document.querySelector('.fr-chart .fr-error')?.textContent).toBe('The table has no column “Food”.')
    await note.do(() => note.view.dispatch({ changes: { from: at + 2, to: at + 7, insert: 'Food' } }))
    expect(note.shown()).toContain('Food by Month')
  })
})

describe('the toolbar of a chart', () => {
  it('changes the type, the columns and the stacks', async () => {
    const note = await open(table + '\n\n' + block('type: column'))
    await note.openTools()
    expect(note.has('Stacked')).toBe(false)
    await note.press('Area')
    expect(note.shown()).toMatch(/^Area chart/)
    await note.press('Values')
    // No label is there twice, so there is nothing to combine.
    expect(note.has('Average')).toBe(false)
    await note.press('Travel')
    await note.press('Stacked')
    expect(note.text()).toBe(table + '\n\n' + block('type: area\nvalues: [Food, Travel]\nstacked: true'))
    expect(note.shown()).toBe('Area chart of Food, Travel by Month. May €40, €30; June €50, €10')
    await note.press('Values')
    await note.press('Food')
    expect(note.text()).toContain('values: [Travel]')
    // A chart keeps at least one.
    await note.press('Travel')
    expect(note.text()).toContain('values: [Travel]')
  })

  it('shows one column in a donut, and combines rows with the same label', async () => {
    const note = await open(
      table.replace('June', 'May') + '\n\n' + block('type: donut\nvalues: [Food, Travel]'),
    )
    expect(note.shown()).toBe('Donut chart of Food by Month. May €90')
    await note.openTools()
    await note.press('Values')
    await note.press('Travel')
    expect(note.text()).toContain('values: [Travel]')
    await note.press('Average')
    expect(note.shown()).toContain('May €20')
    await note.press('Count')
    expect(note.text()).toContain('combine: count')
    expect(note.shown()).toBe('Donut chart of Count by Month. May 2')
  })

  it('helps out of a column that is gone', async () => {
    const note = await open(table + '\n\n' + block('type: line\nvalues: [Rent]'))
    expect(note.shown()).toBe('The table has no column “Rent”.')
    await note.openTools()
    await note.press('Values')
    await note.press('Food')
    await note.press('Rent')
    expect(note.text()).toContain('values: [Food]')
    expect(note.shown()).toContain('Line chart of Food')
  })
})

describe('a new chart', () => {
  it('goes below its table with the toolbar open, once', async () => {
    const note = await open('Text\n\n' + table + '\n\nMore')
    await note.do(() => chartTable(note.view, 6))
    expect(note.text().replace(/\n+/g, '\n')).toBe(
      ('Text\n' + table + '\n' + block('type: column') + '\nMore').replace(/\n+/g, '\n'),
    )
    expect(note.isOpen()).toBe(true)
    const text = note.text()
    await note.do(() => note.view.dispatch({ effects: setView.of(null) }))
    expect(note.isOpen()).toBe(false)
    await note.do(() => chartTable(note.view, 6))
    expect(note.isOpen()).toBe(true)
    expect(note.text()).toBe(text)
  })

  it('brings a table with it if the note has none', async () => {
    const note = await open('')
    await note.do(() => insertBlock(note.view, 'chart'))
    expect(note.text()).toMatch(/^\| Trail[^]+```folio-chart\ntype: column\n/)
    expect(note.isOpen()).toBe(true)
    expect(note.shown()).toContain('Ascent (m) by Trail')
  })

  it('has no place at an example of a table', async () => {
    const text = '```\n' + table + '\n```'
    const note = await open(text)
    await note.do(() => chartTable(note.view, 4))
    expect(note.text()).toBe(text)
  })
})
