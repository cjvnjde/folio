import { expect, it } from 'vitest'
import { fullKind } from './openFile'

it('knows which files can cover a note', () => {
  const kind = (path: string, size = 1000) => fullKind({ kind: 'asset', path, size })
  expect(
    ['Plan.excalidraw', 'a/Paper.PDF', 'prices.csv', 'data.tsv', 'a.py', 'page.html'].map((p) => kind(p)),
  ).toEqual(['canvas', 'PDF', 'table', 'table', 'file', 'page'])
  expect(['Plan.docx', 'Costs.XLSX', 'Talk.pptx', 'Origin.epub'].map((p) => kind(p))).toEqual([
    'document',
    'spreadsheet',
    'presentation',
    'book',
  ])
  expect(['photo.png', 'film.mp4', 'tone.mp3', 'thing.zip'].map((path) => kind(path))).toEqual(
    Array(4).fill(undefined),
  )
  expect(kind('huge.csv', 1e9)).not.toBe('table')
  expect(fullKind({ kind: 'note', path: 'Paper.pdf', size: 1 })).toBeUndefined()
})
