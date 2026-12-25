import inter from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf?inline'
import { expect, it, vi } from 'vitest'
import { blankFont } from './blankFont'
import { charsOf, finish, fromLeft, missingIn } from './letters'

const has = charsOf(new Uint8Array(await (await fetch(inter)).arrayBuffer()))

it('knows the letters of a font', () => {
  for (const char of 'Añ€ЇґΩệ') expect([char, has(char.codePointAt(0)!)]).toEqual([char, true])
  for (const char of '日ع한😀') expect([char, has(char.codePointAt(0)!)]).toEqual([char, false])
})

it.each([
  ['nothing', 'Щось — “naïve” 100 €\n\ttext\u200d\ufe0f', []],
  ['the words', 'Tokyo 東京 and 京都.', ['東京', '京都']],
  ['words with what is between them', 'a: مرحبا، نص 123 مع b', ['مرحبا، نص 123 مع']],
  ['a letter with its accent', 'x e\u20e3 y', ['e\u20e3']],
])('finds what a font can not write: %s', (_, text, expected) => {
  expect(missingIn(text, has).map(([from, to]) => text.slice(from, to))).toEqual(expected)
})

it.each([
  ['日本 text', '日本 text'],
  ['שלום', 'םולש'],
  ['مع 123 نص', 'صن 123 عم'],
  ['नमस्ते שלום', 'नमस्ते םולש'],
])('turns only words from right to left around: %s', (text, expected) => {
  expect(fromLeft(text)).toBe(expected)
})

it('makes a font with empty letters', () => {
  const font = blankFont(
    new Map([
      [0x1f600, 1.25],
      [0x65e5, 1],
    ]),
  )
  const blank = charsOf(font)
  expect([0x65e5, 0x1f600, 0x41].map(blank)).toEqual([true, true, false])
  const view = new DataView(font.buffer)
  // The sum of each table is what the list of them says.
  const names = Array.from({ length: view.getUint16(4) }, (_, i) => {
    const at = 12 + 16 * i
    const [sum, from, length] = [4, 8, 12].map((part) => view.getUint32(at + part))
    let found = 0
    for (let part = from; part < from + length; part += 4) found = (found + view.getUint32(part)) >>> 0
    expect(found).toBe(sum)
    return String.fromCharCode(...font.subarray(at, at + 4))
  })
  expect(names).toEqual(['cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'post'])
  const hmtx = view.getUint32(12 + 16 * 4 + 8)
  expect([4, 8].map((at) => view.getUint16(hmtx + at))).toEqual([1000, 1250])
})

it('leaves the pages as they are, and puts unseen text where the font has no letters', async () => {
  const context = { measureText: (text: string) => ({ width: text === '東' ? 100 : 50 }) }
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) })
  const font = { family: 'Inter', weight: 600, italic: 0, preserveWhitespace: 0, decorationLineMask: 1 }
  const line = { x: 0, y: 0, w: 10, h: 10 }
  const piece = { flags: 0x1141, divisionDisable: true, renderMode: 0 }
  const data = {
    images: [],
    fonts: [],
    nodes: [
      { ...piece, id: 0, parent: -1, ext: { breakBefore: 1, breakAfter: 1, tableRole: 2, tableFlags: 1 } },
      // The library draws this one itself.
      {
        ...piece,
        id: 1,
        parent: 0,
        text: 'é 東x 東',
        font,
        renderMode: 1,
        lines: [
          { ...line, start: 0, end: 7 },
          { ...line, start: 8, end: 11 },
        ],
      },
      { ...piece, id: 2, parent: 0, ext: { containingBlock: 0 } },
      { ...piece, id: 3, parent: 2, text: 'one\ntwo', font, lines: [{ ...line, start: 0, end: 7 }] },
    ],
  }
  await finish(data as unknown as Parameters<typeof finish>[0], () => (char) => char < 0x3000)
  const [page, first, second, box, plain] = data.nodes as unknown as Record<string, unknown>[]
  expect(page).toMatchObject({ flags: 0x41, divisionDisable: false })
  expect(page.ext).toEqual({
    breakBefore: 0,
    breakAfter: 0,
    tableRole: 0,
    tableFlags: 0,
    containingBlock: undefined,
  })
  const unseen = { family: 'Folio Blank', weight: 400, preserveWhitespace: 1, decorationLineMask: 0 }
  expect(first).toMatchObject({ text: 'é 東x', renderMode: 3, font: unseen, lines: [{ start: 0, end: 7 }] })
  expect(second).toMatchObject({ text: '東', renderMode: 3, lines: [{ start: 0, end: 3 }] })
  // The others keep their places among each other.
  expect([box, plain].map(({ id, parent }) => [id, parent])).toEqual([
    [3, 0],
    [4, 3],
  ])
  expect(box.ext).toMatchObject({ containingBlock: 0 })
  expect(plain).toMatchObject({ text: 'one two', font: { family: 'Inter', preserveWhitespace: 1 } })
  const [added] = data.fonts as { family: string; bytes: Uint8Array }[]
  expect([added.family, charsOf(added.bytes)(0x6771)]).toEqual(['Folio Blank', true])
})
