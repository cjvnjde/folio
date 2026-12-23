import type { CanvasCall, CanvasEdit, CanvasResult, Document } from '../api'
import { openBoard } from '../editor/whiteboard'
import type { Pictures } from '../editor/whiteboardAnswer'
import { LoadError } from '../lib/lazyPart'
import type { Vault } from '../sync/types'
import { imagePath } from '../vault/fileTypes'
import { attachmentFolder, availableName, basename, dirname } from '../vault/paths'
import type { AssistantProps } from './types'

// The canvases that the assistant looks at and changes. Only the browser can read and draw
// them, so a run asks for them here. Nothing changes before the run is over.

async function load() {
  try {
    const [scenes, answers, { emptyCanvas }] = await Promise.all([
      import('../editor/whiteboardScene'),
      import('../editor/whiteboardAnswer'),
      import('../editor/insertCanvas'),
    ])
    return { ...scenes, ...answers, emptyCanvas }
  } catch (error) {
    throw new LoadError(error)
  }
}
type Tools = Awaited<ReturnType<typeof load>>

// Larger ones would only make the file slow. Excalidraw has the same limit.
const longestSide = 1440

async function shrink(image: HTMLImageElement, blob: Blob) {
  const { naturalWidth: width, naturalHeight: height } = image
  const scale = longestSide / Math.max(width, height)
  if (scale >= 1 || blob.type === 'image/svg+xml') return { blob, width, height }
  const canvas = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale))
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  const type = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png'
  return {
    blob: await canvas.convertToBlob({ type, quality: 0.9 }),
    width: canvas.width,
    height: canvas.height,
  }
}

/** The pictures of the vault that some changes put on a canvas. */
async function picturesFor({ entries, assetURL }: Vault, edits: CanvasEdit[], { pictureFile }: Tools) {
  const pictures: Pictures = new Map()
  const paths = new Set(edits.flatMap(({ add = [] }) => add.map(({ image }) => image)))
  for (const path of paths) {
    const entry = entries.find((one) => !one.deleted && one.path === path)
    if (!path || !entry || !imagePath.test(path)) continue
    const url = await assetURL(entry.id)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${path} could not be loaded.`)
    const image = new Image()
    image.src = url
    await image.decode()
    const { blob, width, height } = await shrink(image, await response.blob())
    const id = entry.hash || entry.id
    pictures.set(path, { id, width, height, file: await pictureFile(id, blob) })
  }
  return pictures
}

/** Tells a run what is on a canvas after the changes it wants to make. */
export async function lookAtCanvas(
  { vault, session, dark }: AssistantProps,
  doc: Document,
  call: CanvasCall,
): Promise<CanvasResult> {
  const { entry, name, edits = [] } = call
  const tools = await load()
  const scene = entry
    ? (openBoard(entry.id)?.scene ?? tools.readScene(await vault.readAsset(entry.id)))
    : tools.readScene('')
  const result = await tools.describeScene(scene, call, await picturesFor(vault, edits, tools), dark)
  if (entry) return result
  const folder = attachmentFolder(session.assets, doc.path)
  return { ...result, path: availableName(vault.entries, folder, `${name}.excalidraw`) }
}

/** Makes the changes of a run. On a canvas that is open, they can be undone. */
export async function changeCanvas(vault: Vault, id: string, edits: CanvasEdit[]) {
  const tools = await load()
  const pictures = await picturesFor(vault, edits, tools)
  const board = openBoard(id)
  if (board) board.draw(await tools.changeScene(board.scene, edits, pictures))
  else
    await vault.editAsset(id, async (text) =>
      tools.writeScene(await tools.changeScene(tools.readScene(text), edits, pictures)),
    )
}

export async function createCanvas(vault: Vault, path: string, edits: CanvasEdit[]) {
  const tools = await load()
  const scene = await tools.changeScene(tools.readScene(''), edits, await picturesFor(vault, edits, tools))
  const file = new File([tools.writeScene(scene)], basename(path))
  const entry = await vault.upload(file, dirname(path))
  if (entry.path !== path) throw new Error(`${path} already exists.`)
}
