// @vitest-environment jsdom
import '../testing/testDom'
import { EditorView } from '@codemirror/view'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { OpenedAsset } from '../../sync/types'
import { coverOf, FullView } from '../parts/fullView'
import { openBoard, openCanvas } from './whiteboard'
import { openWhiteboard } from './WhiteboardPage'

// Excalidraw is not what these tests are about. A scene is the text of its file here.
vi.mock('./WhiteboardPage', () => ({ openWhiteboard: vi.fn() }))
vi.mock('./whiteboardScene', () => ({
  readScene: (text: string) => text,
  writeScene: (scene: string) => scene,
}))
beforeEach(() => vi.mocked(openWhiteboard).mockClear())

function openNote() {
  const note = new EditorView({ parent: document.body })
  onTestFinished(async () => {
    await coverOf(note)?.leave()
    note.destroy()
  })
  return note
}
const opened = () => vi.mocked(openWhiteboard).mock.lastCall![1]

it('passes on that nothing shows an open canvas any more, and says why it is not saved', async () => {
  const large = new Error('Plan.excalidraw exceeds the upload limit.')
  const file: OpenedAsset = { text: 'v1', changed() {}, close: vi.fn().mockRejectedValue(large) }
  const onError = vi.fn()
  await openCanvas(openNote(), 'plan', { openAsset: async () => file, onError })
  await expect(opened().close(true)).rejects.toThrow(large)
  expect(file.close).toHaveBeenCalledExactlyOnceWith(true)
  expect(onError).toHaveBeenCalledExactlyOnceWith(large.message)
})

it('can still be drawn on after it could not be saved', async () => {
  const close = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockResolvedValue('hash')
  const file: OpenedAsset = { text: 'v1', changed: vi.fn(), close }
  await openCanvas(openNote(), 'sketch', { openAsset: async () => file })
  await expect(opened().close()).rejects.toThrow('Offline')
  expect(openBoard('sketch')).toBeDefined()
  await opened().close()
  expect(openBoard('sketch')).toBeUndefined()
})

it('covers the note at once, and closes its file if it is left before that is there', async () => {
  const file: OpenedAsset = { text: 'v1', changed() {}, close: vi.fn(async () => 'hash') }
  let arrive!: (file: OpenedAsset) => void
  const openAsset = vi.fn(() => new Promise<OpenedAsset>((resolve) => (arrive = resolve)))
  const note = openNote()
  const opening = openCanvas(note, 'map', { openAsset })
  expect(coverOf(note)!.file.id).toBe('map')
  await vi.waitFor(() => expect(openAsset).toHaveBeenCalled())
  await coverOf(note)!.leave()
  const other = new FullView(note, 'paper', 'PDF')
  arrive(file)
  await opening
  expect(openWhiteboard).not.toHaveBeenCalled()
  expect(file.close).toHaveBeenCalledOnce()
  expect(coverOf(note)).toBe(other)
})

it('goes back to the note when it can not be read', async () => {
  const note = openNote()
  const onError = vi.fn()
  await openCanvas(note, 'old', { openAsset: () => Promise.reject(new Error('Offline')), onError })
  expect(onError).toHaveBeenCalledExactlyOnceWith('Offline')
  expect(coverOf(note)).toBeUndefined()
  // It can be tried again.
  await openCanvas(note, 'old', {
    openAsset: async () => ({ text: 'v1', changed() {}, close: async () => 'hash' }),
  })
  expect(openBoard('old')).toBeDefined()
})
