// @vitest-environment jsdom
import '../testing/testDom'
import type { EditorView } from '@codemirror/view'
import { expect, it, vi } from 'vitest'
import type { OpenedAsset } from '../../sync/types'
import { openCanvas } from './whiteboard'
import { openWhiteboard } from './WhiteboardPage'

// Excalidraw is not what these tests are about. A scene is the text of its file here.
vi.mock('./WhiteboardPage', () => ({ openWhiteboard: vi.fn() }))
vi.mock('./whiteboardScene', () => ({
  readScene: (text: string) => text,
  writeScene: (scene: string) => scene,
}))

it('passes on that nothing shows an open canvas any more, and says why it is not saved', async () => {
  const large = new Error('Plan.excalidraw exceeds the upload limit.')
  const file: OpenedAsset = { text: 'v1', changed() {}, close: vi.fn().mockRejectedValue(large) }
  const onError = vi.fn()
  await openCanvas({} as EditorView, 'plan', { openAsset: async () => file, onError })
  const [, , board] = vi.mocked(openWhiteboard).mock.lastCall!
  await expect(board.close(true)).rejects.toThrow(large)
  expect(file.close).toHaveBeenCalledExactlyOnceWith(true)
  expect(onError).toHaveBeenCalledExactlyOnceWith(large.message)
})
