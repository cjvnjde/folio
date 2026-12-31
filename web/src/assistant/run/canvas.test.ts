import { beforeEach, expect, it, vi } from 'vitest'
import { fetchAssetVersion } from '../../api'
import { openBoard } from '../../editor/whiteboard/whiteboard'
import type { Vault } from '../../sync/types'
import { changeCanvas, createCanvas, lookAtCanvas } from './canvas'
import { file } from '../testing'

// Excalidraw is not what these tests are about. A shape is a word here, its version the
// number after it, and a change adds words.
interface Words {
  elements: string[]
  files: object
}
vi.mock('../../api', () => ({ fetchAsset: vi.fn(), fetchAssetVersion: vi.fn() }))
vi.mock('../../editor/whiteboard/whiteboard', () => ({ openBoard: vi.fn() }))
vi.mock('../../editor/whiteboard/insertCanvas', () => ({ emptyCanvas: '' }))
vi.mock('../../editor/whiteboard/whiteboardShapes', () => ({
  goBack: (older: string[], now: string[]) => [...older, `instead of ${now.join('+')}`],
}))
vi.mock('../../editor/whiteboard/whiteboardScene', () => ({
  readScene: (text: string) => ({ elements: text ? text.split(',') : [], files: { [text]: 1 } }),
  writeScene: ({ elements }: Words) => elements.join(),
}))
vi.mock('../../editor/whiteboard/whiteboardAnswer', () => {
  const change = (scene: Words, edits: { id: string }[]) => ({
    ...scene,
    elements: [...scene.elements, ...edits.map(({ id }) => id)],
  })
  return {
    changeScene: async (scene: Words, edits: { id: string }[]) => change(scene, edits),
    describeScene: async (scene: Words, { edits = [] }: { edits?: { id: string }[] }) =>
      change(scene, edits).elements,
  }
})

const entry = file('Plan.excalidraw', { kind: 'asset', revision: 3 })
const edits = [{ id: 'new' }]
function setup(text = 'now') {
  const vault = {
    entries: [entry],
    text,
    readAsset: vi.fn(async () => vault.text),
    editAsset: async (_id: string, change: (text: string) => Promise<string>) => {
      vault.text = await change(vault.text)
    },
    upload: vi.fn(async (made: File, folder: string) => {
      vault.text = await made.text()
      return { path: folder + made.name }
    }),
  }
  return vault as typeof vault & Vault
}
beforeEach(() => {
  vi.mocked(openBoard).mockReset()
  vi.mocked(fetchAssetVersion)
    .mockReset()
    .mockResolvedValue(new Blob(['before']))
})

it('looks at the version that the assistant goes back to, also of an open canvas', async () => {
  vi.mocked(openBoard).mockReturnValue({ scene: { elements: ['open'] } } as never)
  const vault = setup()
  const look = (revision?: number) => lookAtCanvas(() => vault, false, { id: 'call', entry, revision, edits })
  expect(await look()).toEqual(['open', 'new'])
  expect(await look(1)).toEqual(['before', 'new'])
  expect(fetchAssetVersion).toHaveBeenCalledExactlyOnceWith(entry, 1)
})

it('puts an older version with its changes in place of a canvas', async () => {
  const vault = setup()
  await changeCanvas(vault, entry.id, edits)
  expect(vault.text).toBe('now,new')
  await changeCanvas(vault, entry.id, edits, 'before')
  expect(vault.text).toBe('before,instead of now+new,new')
})

it('draws it where the owner looks at the canvas, with the pictures of both', async () => {
  const draw = vi.fn()
  vi.mocked(openBoard).mockReturnValue({ scene: { elements: ['open'], files: { mine: 1 } }, draw } as never)
  const vault = setup()
  await changeCanvas(vault, entry.id, edits, 'before')
  expect(draw).toHaveBeenCalledExactlyOnceWith({
    elements: ['before', 'instead of open', 'new'],
    files: { mine: 1, before: 1 },
  })
  expect(vault.text).toBe('now')
})

it('makes a copy of an older version', async () => {
  const vault = setup()
  await createCanvas(vault, 'Copy.excalidraw', edits, entry, 'before')
  expect(vault.text).toBe('before,new')
  await createCanvas(setup(), 'Copy.excalidraw', edits, entry)
  expect(vault.readAsset).not.toHaveBeenCalled()
})
