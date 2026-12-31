import {
  fetchAsset,
  fetchAssetVersion,
  type CanvasCall,
  type CanvasEdit,
  type CanvasResult,
  type Entry,
} from '../../api'
import { openBoard } from '../../editor/whiteboard/whiteboard'
import type { Pictures } from '../../editor/whiteboard/whiteboardAnswer'
import type { Scene } from '../../editor/whiteboard/whiteboardScene'
import { loadPart } from '../../lib/lazyPart'
import type { Vault } from '../../sync/types'
import { imagePath } from '../../vault/fileTypes'
import { basename, dirname } from '../../vault/paths'

// The canvases that the assistant and connected agents look at and change. Only the browser
// can read and draw them, so the server asks for them here. The changes of a run are made
// when it is over, and those of an agent by the server.

async function load() {
  const [scenes, answers, { goBack }, { emptyCanvas }] = await loadPart(
    Promise.all([
      import('../../editor/whiteboard/whiteboardScene'),
      import('../../editor/whiteboard/whiteboardAnswer'),
      import('../../editor/whiteboard/whiteboardShapes'),
      import('../../editor/whiteboard/insertCanvas'),
    ]),
  )
  return { ...scenes, ...answers, goBack, emptyCanvas }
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

// The newest version of a canvas, or what is on the server for an agent.
async function contents({ readScene }: Tools, vault: Vault, entry?: Entry, saved?: boolean) {
  if (!entry) return readScene('')
  if (saved) return readScene(await (await fetchAsset(entry)).text())
  return openBoard(entry.id)?.scene ?? readScene(await vault.readAsset(entry.id))
}

/** An older version of a canvas, or one that is in the trash. */
const olderCanvas = async (entry: Entry, revision: number) =>
  (await fetchAssetVersion(entry, revision)).text()

/** Tells what is on a canvas after some changes. */
export async function lookAtCanvas(
  vault: () => Vault,
  dark: boolean,
  call: CanvasCall,
): Promise<CanvasResult> {
  const { entry, revision, edits = [], saved } = call
  // An agent can use a picture that this device has not heard of.
  if (saved && edits.some(({ add = [] }) => add.some(({ image }) => image))) await vault().sync()
  const tools = await load()
  const scene =
    entry && revision
      ? tools.readScene(await olderCanvas(entry, revision))
      : await contents(tools, vault(), entry, saved)
  return tools.describeScene(scene, call, await picturesFor(vault(), edits, tools), dark)
}

/**
 * Makes the changes of a run, on the canvas as it is or on the text of an older version. When
 * the canvas is open, they can be undone.
 */
export async function changeCanvas(vault: Vault, id: string, edits: CanvasEdit[], older?: string) {
  const tools = await load()
  const pictures = await picturesFor(vault, edits, tools)
  const changed = (now: Scene) => {
    if (older === undefined) return tools.changeScene(now, edits, pictures)
    const then = tools.readScene(older)
    const files = { ...now.files, ...then.files }
    const elements = tools.goBack(then.elements, now.elements)
    return tools.changeScene({ ...then, files, elements }, edits, pictures)
  }
  const board = openBoard(id)
  if (board) board.draw(await changed(board.scene))
  else await vault.editAsset(id, async (text) => tools.writeScene(await changed(tools.readScene(text))))
}

/** Makes a canvas, empty or with what is on another one or was in an older version of that. */
export async function createCanvas(
  vault: Vault,
  path: string,
  edits: CanvasEdit[],
  from?: Entry,
  older?: string,
) {
  const tools = await load()
  const start = older === undefined ? await contents(tools, vault, from) : tools.readScene(older)
  const scene = await tools.changeScene(start, edits, await picturesFor(vault, edits, tools))
  const file = new File([tools.writeScene(scene)], basename(path))
  const entry = await vault.upload(file, dirname(path))
  if (entry.path !== path) throw new Error(`${path} already exists.`)
}
