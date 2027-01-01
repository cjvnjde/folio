import { EditorState } from '@codemirror/state'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { markdownSupport } from '../../markdown/grammar'
import { LiveSheets, type Around } from './liveSheets'
import { setCells } from './setCells'
import { emptySheet, parseSheet, printSheet, type SheetFile, type Tab } from './sheetFile'
import './testEngine'

vi.mock('./engine', () => ({ startEngine: async () => {} }))

const entry = (path: string): Entry => ({ id: path, path, kind: 'asset', revision: 1, size: 20, hash: '1' })
const sheet = (rest: Partial<SheetFile>, ...tabs: Partial<Tab>[]) =>
  printSheet({
    ...emptySheet(),
    ...rest,
    tabs: tabs.map((tab, at) => ({ id: `${at}`, name: at ? `Tab ${at + 1}` : 'Trip', ...tab })),
  })

let files: Record<string, string>
let around: Around
const open: LiveSheets[] = []
beforeEach(() => {
  files = {
    'assets/Budget.sheet': sheet(
      { names: [{ name: 'Costs', formula: 'Trip!$B$2:$B$3' }] },
      {
        cells: {
          A1: 'What',
          B1: 'Price',
          A2: 'Hotel',
          B2: 100,
          A3: 'Food',
          B3: '=B2/3',
          C2: '2027-05-07',
          C3: true,
        },
        looks: { 'B2:B3': { format: '$0.00' } },
      },
      { cells: { A1: '=IMPORTRANGE("Rates","Trip!A1")' } },
    ),
    'assets/Rates.sheet': sheet({}, { cells: { A1: 1.1 } }),
    'Secret.sheet': sheet({}, { cells: { A1: 'secret' } }),
  }
  vi.stubGlobal('fetch', async (url: string) => new Response(files[url]))
  const text = 'The ![[Budget.sheet]] and `[[Secret.sheet]]`'
  around = {
    path: 'Trip.md',
    doc: EditorState.create({ doc: text }).doc,
    tree: markdownSupport.language.parser.parse(text),
    entries: Object.keys(files).map(entry),
    assetURL: async (id) => id,
    editAsset: async (id, change) => {
      files[id] = await change(files[id])
      touch(id)
    },
  }
})
afterEach(() => open.splice(0).forEach((one) => one.stop()))

/** A file has a new version. */
const touch = (id: string) =>
  (around = {
    ...around,
    entries: around.entries.map((one) => (one.id === id ? { ...one, hash: one.hash + 1 } : one)),
  })

function sheets() {
  const live = new LiveSheets(() => around)
  open.push(live)
  return {
    live,
    /** What a range had each time that it was told. */
    watch: (name: string, range = '') => {
      const heard: unknown[] = []
      const stop = live.watch(name, range, (json) => heard.push(JSON.parse(json)))
      return { heard, stop }
    },
  }
}

it('gives the values of a range, and how they look', async () => {
  const { watch } = sheets()
  const [all, named, column, other] = ['', 'costs', 'Trip!A:A', "'Tab 2'!A1"].map((range) =>
    watch('Budget', range),
  )
  await vi.waitUntil(() => other.heard.length)
  expect(all.heard).toEqual([
    {
      values: [
        ['What', 'Price', null],
        ['Hotel', 100, '2027-05-07'],
        ['Food', 33.3333333333333, true],
      ],
      texts: [
        ['What', 'Price', ''],
        ['Hotel', '$100.00', '2027-05-07'],
        ['Food', '$33.33', 'TRUE'],
      ],
    },
  ])
  expect(named.heard).toMatchObject([{ texts: [['$100.00'], ['$33.33']] }])
  expect(column.heard).toMatchObject([{ values: [['What'], ['Hotel'], ['Food']] }])
  expect(other.heard).toMatchObject([{ values: [[1.1]] }])
})

it('tells only what has changed, also in a file that formulas take cells from', async () => {
  const { live, watch } = sheets()
  const [first, second] = [watch('assets/Budget.sheet', 'B2'), watch('Budget', "'Tab 2'!A1")]
  await vi.waitUntil(() => first.heard.length && second.heard.length)
  files['assets/Rates.sheet'] = sheet({}, { cells: { A1: 1.2 } })
  touch('assets/Rates.sheet')
  live.check()
  await vi.waitUntil(() => second.heard.length === 2)
  expect(second.heard[1]).toMatchObject({ values: [[1.2]] })
  expect(first.heard).toHaveLength(1)
})

it('gives nothing of a sheet that the note does not show, or of a range that is not there', async () => {
  const { live, watch } = sheets()
  const asked = [
    watch('Secret'),
    watch('Rates'),
    watch('Missing'),
    watch('Budget', 'Nope!A1'),
    watch('Budget', 'A1:Z999'),
  ]
  await vi.waitUntil(() => asked.every(({ heard }) => heard.length))
  expect(asked.flatMap(({ heard }) => heard)).toEqual([null, null, null, null, null])
  await expect(live.set('Secret', { A1: 1 })).rejects.toThrow('This note shows no sheet "Secret"')
  expect(parseSheet(files['Secret.sheet']).tabs[0].cells).toEqual({ A1: 'secret' })
})

it('saves values that come close together at once, and formulas as text', async () => {
  const editAsset = vi.fn(around.editAsset)
  around = { ...around, editAsset }
  const { live, watch } = sheets()
  const { heard } = watch('Budget', 'B2:B3')
  await vi.waitUntil(() => heard.length)
  await Promise.all([live.set('Budget', { B2: 10 }), live.set('Budget', { B2: 30, A3: null, D1: '=B2' })])
  live.check()
  await vi.waitUntil(() => heard.length === 2)
  expect(heard[1]).toMatchObject({ values: [[30], [10]] })
  expect(editAsset).toHaveBeenCalledTimes(1)
  const { cells } = parseSheet(files['assets/Budget.sheet']).tabs[0]
  expect(Object.keys(cells!)).toEqual(['A1', 'B1', 'D1', 'A2', 'B2', 'C2', 'B3', 'C3'])
  expect(cells!.D1).toBe("'=B2")
  for (const wrong of [null, [1], { B2: {} }, { B2: 'x'.repeat(20_000) }])
    await expect(live.set('Budget', wrong)).rejects.toThrow()
  await expect(live.set('Budget', { 'B2:B3': 1 })).rejects.toThrow('There is no cell B2:B3 in this sheet.')
})

it('writes into other tabs, and over a formula that fills cells', () => {
  const text = sheet({}, { arrays: { 'A1:A2': '=B1:B2*2' } }, {})
  const file = parseSheet(setCells(text, { A1: 5, "'Tab 2'!C4": '2027-01-02', 'Tab 2!D4': '' }))
  expect(file.tabs).toMatchObject([{ cells: { A1: 5 } }, { cells: { C4: '2027-01-02' } }])
  expect(file.tabs[0].arrays).toBeUndefined()
})
