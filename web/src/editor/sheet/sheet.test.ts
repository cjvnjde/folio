// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { redraw } from '../text/reveal'
import { openNote, settled } from '../testing/testNote'
import { emptySheet, parseSheet, printSheet, type Tab } from './sheetFile'
import './testEngine'

vi.mock('./engine', () => ({ startEngine: async () => {} }))

const entry = (path: string, kind: Entry['kind'] = 'asset'): Entry => ({
  id: path,
  path,
  kind,
  revision: 1,
  size: 20,
  hash: '1',
})
const sheet = (...tabs: Partial<Tab>[]) =>
  printSheet({
    ...emptySheet(),
    tabs: tabs.map((tab, at) => ({ id: `${at}`, name: `Tab ${at + 1}`, ...tab })),
  })
let files: Record<string, string>
beforeEach(() => {
  files = {}
  vi.stubGlobal('fetch', async (url: string) =>
    url in files ? new Response(files[url]) : new Response('', { status: 404 }),
  )
  // A letter is as wide as half of its size.
  const measureText = (text: string) => ({ width: text.length * 6 }) as TextMetrics
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    measureText,
  } as unknown as CanvasRenderingContext2D & GPUCanvasContext)
})

async function open(text = '![[Budget.sheet]]') {
  const entries = [...Object.keys(files).map((path) => entry(path)), entry('Trips/Kyoto.md', 'note')]
  const onLink = vi.fn()
  const note = await openNote(`Before\n\n${text}\n`, { entries, assetURL: async (id: string) => id, onLink })
  const host = note.view.dom
  await vi.waitUntil(() => host.querySelector('.drawn-sheet, .fr-error'))
  await settled()
  const rows = () =>
    Array.from(host.querySelectorAll<HTMLTableRowElement>('.drawn-sheet tr'), (row) =>
      Array.from(row.cells, (cell) => cell.textContent),
    )
  return {
    ...note,
    host,
    entries,
    onLink,
    rows,
    cell: (at: string) => host.querySelector<HTMLTableCellElement>(`[data-cell="${at}"]`)!,
  }
}

it('shows what the formulas give, as the cells look', async () => {
  files['Budget.sheet'] = sheet({
    columns: { A: 120, C: { hidden: true } },
    merged: ['A1:B1'],
    cells: { A1: 'Trip', A2: 'Hotel', B2: 12.5, C2: 'secret', D2: '=B2*2', A3: '2027-05-07', B3: true },
    looks: {
      A1: { bold: true, align: 'center', fill: '#ffeeaa' },
      B2: { format: '$0.00', color: '#ff0000' },
    },
  })
  const { rows, cell, host } = await open()
  expect(rows()).toEqual([
    ['Trip', ''],
    ['Hotel', '$12.50', '25'],
    ['2027-05-07', 'TRUE', ''],
  ])
  expect(cell('1:1').colSpan).toBe(2)
  expect(cell('1:1').style).toMatchObject({ fontWeight: '600', textAlign: 'center' })
  expect(cell('1:1').style.backgroundColor).toBe('rgb(255, 238, 170)')
  expect(cell('2:2').style).toMatchObject({ color: 'rgb(255, 0, 0)', textAlign: 'end' })
  expect(Array.from(host.querySelectorAll('col'), (one) => one.style.width)[0]).toBe('120px')
  expect(host.querySelector('.drawn-tabs')).toBeNull()
})

it('lets a long text go on over empty cells beside it', async () => {
  const long = 'A long text that needs more room'
  files['Budget.sheet'] = sheet({
    columns: { 'A:D': 60 },
    cells: { A1: long, D1: 1, A2: long, B2: 1, A3: long, D3: 2 },
    looks: { A3: { wrap: true } },
  })
  const { cell } = await open()
  expect([cell('1:1').colSpan, cell('2:1').colSpan, cell('3:1').colSpan]).toEqual([3, 1, 1])
})

it('has its tabs below, and shows the start of a long one', async () => {
  files['Budget.sheet'] = sheet(
    { cells: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`A${i + 1}`, i + 1])) },
    { cells: { A1: 'second' } },
    { hidden: true, cells: { A1: 'hidden' } },
  )
  const { host, rows } = await open()
  expect(rows()).toHaveLength(60)
  expect(host.querySelector('.fr-more')!.textContent).toBe('The first 60 of 70 rows.')
  const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')]
  expect(tabs.map((tab) => tab.textContent)).toEqual(['Tab 1', 'Tab 2'])
  tabs[1].click()
  expect(rows()).toEqual([['second']])
  expect(tabs.map((tab) => tab.ariaSelected)).toEqual(['false', 'true'])
})

it('leads to notes and to addresses', async () => {
  files['Budget.sheet'] = sheet({
    cells: { A1: 'Kyoto', A2: 'Web', A3: 'Bad', A4: 'Below' },
    links: { A1: '[[Kyoto]]', A2: 'https://example.com/', A3: 'javascript:alert(1)', A4: '#Tab 1!A1' },
  })
  const { host, onLink, cell } = await open()
  const links = [...host.querySelectorAll<HTMLElement>('.drawn-sheet :is(a, button)')]
  expect(links.map((link) => link.textContent)).toEqual(['Kyoto', 'Web'])
  links[0].click()
  expect(onLink.mock.calls[0].slice(0, 2)).toEqual(['Kyoto', true])
  expect(cell('3:1').textContent).toBe('Bad')
})

it('follows the files that it takes cells from', async () => {
  files['Budget.sheet'] = sheet({ cells: { A1: '=IMPORTRANGE("Prices","Tab 1!B2")*2' } })
  files['Prices.sheet'] = sheet({ cells: { B2: 21 } })
  const { rows, entries, update, view } = await open()
  expect(rows()).toEqual([['42']])
  files['Prices.sheet'] = sheet({ cells: { B2: 50 } })
  update({ entries: entries.map((one) => (one.path === 'Prices.sheet' ? { ...one, hash: '2' } : one)) })
  view.dispatch({ effects: redraw.of(null) })
  await vi.waitUntil(() => rows()[0][0] === '100')
})

it('shows a sheet with nothing in it, and says when a file is none', async () => {
  files['Budget.sheet'] = printSheet(emptySheet())
  expect(parseSheet(files['Budget.sheet']).tabs).toHaveLength(1)
  const { rows } = await open()
  expect(rows()).toEqual(Array.from({ length: 5 }, () => Array(5).fill('')))
  files['Budget.sheet'] = '{"type":"other"}'
  const { host } = await open()
  expect(host.querySelector('.fr-error')).not.toBeNull()
})

it('edits cells directly inside the note, grows on navigation, recalculates formulas and saves', async () => {
  files['Budget.sheet'] = sheet({
    cells: { A1: 'Hotel', B1: 100, A2: 'Total', B2: '=B1*2' },
  })
  const entries = [entry('Budget.sheet')]
  const editAsset = vi.fn(async (id: string, change: (text: string) => string | Promise<string>) => {
    files[id] = await change(files[id])
  })
  const note = await openNote('Before\n\n![[Budget.sheet]]\n', {
    entries,
    assetURL: async (id: string) => id,
    editAsset,
  })
  const host = note.view.dom
  await vi.waitUntil(() => host.querySelector('.drawn-sheet'))
  await settled()
  const cell = (at: string) => host.querySelector<HTMLTableCellElement>(`td[data-cell="${at}"]`)!

  // Clicking a cell activates inline editing with a blank buffer around the data.
  cell('1:2').click()
  await vi.waitUntil(() => host.querySelector('.fr-sheet.is-inline-active'))
  expect(cell('1:2').classList.contains('is-selected')).toBe(true)
  expect(host.querySelectorAll('.drawn-sheet tr').length).toBeGreaterThan(2)
  expect(host.querySelector<HTMLInputElement>('.drawn-sheet-fx')!.value).toBe('100')

  // Pressing Enter opens the inline cell editor; typing a new number and pressing Enter recalculates B2.
  cell('1:2').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  const input = host.querySelector<HTMLTextAreaElement>('textarea.drawn-sheet-input')!
  expect(input.value).toBe('100')
  input.value = '150'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))

  expect(cell('1:2').textContent).toBe('150')
  expect(cell('2:2').textContent).toBe('300')
  // Focus moved down to B2, whose raw formula shows in the quiet formula strip.
  expect(cell('2:2').classList.contains('is-selected')).toBe(true)
  expect(host.querySelector<HTMLInputElement>('.drawn-sheet-fx')!.value).toBe('=B1*2')
  await vi.waitUntil(() => editAsset.mock.calls.length > 0)
  expect(parseSheet(files['Budget.sheet']).tabs[0].cells?.B1).toBe(150)

  // Moving past the current edge grows more rows automatically (semi-infinite).
  const initialRows = host.querySelectorAll('.drawn-sheet tr').length
  for (let i = 0; i < initialRows; i++) {
    host
      .querySelector<HTMLTableCellElement>('td.is-selected')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  }
  expect(host.querySelectorAll('.drawn-sheet tr').length).toBeGreaterThan(initialRows)

  // Escape leaves inline mode and collapses back to the quiet at-rest table.
  host
    .querySelector<HTMLTableCellElement>('td.is-selected')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await vi.waitUntil(() => !host.querySelector('.fr-sheet.is-inline-active'))
  expect(host.querySelectorAll('.drawn-sheet tr')).toHaveLength(2)
  expect(cell('2:2').textContent).toBe('300')
})
