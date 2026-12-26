import { Fonts, exportScene, getDataURL, getNonDeletedElements } from '@excalidraw/excalidraw'
import { FONT_FAMILY } from '@excalidraw/common'
import { newTextElement } from '@excalidraw/element'
import type { BinaryFileData } from '@excalidraw/excalidraw/types'
import type { CanvasCall, CanvasEdit, CanvasResult } from '../../api'
import { outline, problems } from './whiteboardOutline'
import { writeScene, type Scene } from './whiteboardScene'
import { applyShapes, type Picture } from './whiteboardShapes'

// What the assistant gets to see of a canvas, and the canvas with its changes.

/** A picture of the vault for a canvas, by its path. */
export type Pictures = Map<string, Picture & { file: BinaryFileData }>

export const pictureFile = async (id: string, blob: Blob) =>
  ({
    id,
    dataURL: await getDataURL(blob),
    mimeType: blob.type,
    created: Date.now(),
  }) as BinaryFileData

// Boxes get the size of their text, so its fonts have to be here first.
async function loadFonts(edits: CanvasEdit[]) {
  const shapes = edits.flatMap(({ add = [], change = [] }) => [...add, ...change])
  const text = shapes.map((shape) => shape.text ?? '').join('') || 'A'
  const samples = [FONT_FAMILY.Nunito, FONT_FAMILY.Excalifont].map((fontFamily) =>
    newTextElement({ x: 0, y: 0, text, fontFamily }),
  )
  await Fonts.loadElementsFonts(samples)
}

async function change(scene: Scene, edits: CanvasEdit[], pictures: Pictures, strict: boolean) {
  await loadFonts(edits)
  const { elements, touched, nameOf } = applyShapes(scene.elements, edits, { pictures, strict })
  const shown = new Set(elements.map((element) => element.type === 'image' && element.fileId))
  const added = [...pictures.values()]
    .filter(({ file }) => shown.has(file.id))
    .map(({ file }) => [file.id, file])
  return {
    scene: { ...scene, elements, files: { ...scene.files, ...Object.fromEntries(added) } },
    touched,
    nameOf,
  }
}

/** Makes the changes of a run. Shapes that are gone meanwhile are left out. */
export const changeScene = async (scene: Scene, edits: CanvasEdit[], pictures: Pictures): Promise<Scene> =>
  (await change(scene, edits, pictures, false)).scene

/** The canvas as it is after some changes: everything on it, or where the last of them put shapes. */
export async function describeScene(
  before: Scene,
  { edits = [], all, saved, file }: Pick<CanvasCall, 'edits' | 'all' | 'saved' | 'file'>,
  pictures: Pictures,
  dark: boolean,
): Promise<CanvasResult> {
  const { scene, touched, nameOf: named } = await change(before, edits, pictures, true)
  // What is saved has its final IDs, and the next call needs those.
  const nameOf = saved ? (id: string) => id : named
  const { elements } = scene
  const picture = await draw(scene, dark)
  if (all) return { shapes: outline(elements, nameOf), picture }
  return {
    // The assistant knows the rest, as it just wrote it.
    shapes: outline(elements, nameOf, touched).map(({ id, x, y, width, height }) => ({
      id,
      x,
      y,
      width,
      height,
    })),
    problems: problems(elements, touched, nameOf),
    picture,
    file: saved || file ? writeScene(scene) : undefined,
  }
}

const largest = 1400

// In the colors of the app, so that the assistant sees what everyone else does.
async function draw({ elements, files }: Scene, dark: boolean) {
  const shown = getNonDeletedElements(elements)
  if (!shown.length) return
  const blob = await exportScene({
    type: 'png',
    data: { elements: shown, files },
    config: {
      theme: dark ? 'dark' : 'light',
      canvasBackgroundColor: '#ffffff',
      padding: 16,
      maxWidthOrHeight: largest,
    },
  })
  const url = await getDataURL(blob)
  return url.slice(url.indexOf(',') + 1)
}
