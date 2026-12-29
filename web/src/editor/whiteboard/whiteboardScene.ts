import {
  exportScene,
  getCommonBounds,
  getNonDeletedElements,
  restoreElements,
  serializeAsJSON,
} from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type { AppState, BinaryFiles } from '@excalidraw/excalidraw/types'
import DOMPurify from 'dompurify'
import { placePictures } from './whiteboardPictures'
import type { Box, Drawn } from './whiteboardView'

// What is on a canvas, and a picture of it for the note.

export interface Scene {
  elements: readonly ExcalidrawElement[]
  files: BinaryFiles
  /** Settings of the canvas that Folio doesn't show, such as a grid. */
  appState: Partial<AppState>
}

/** Reads a file in the format of Excalidraw. */
export function readScene(text: string): Scene {
  // A new canvas can be an empty file.
  const data: unknown = text.trim() ? JSON.parse(text) : { type: 'excalidraw' }
  const { type, elements, files, appState } = (data ?? {}) as { type?: string } & Partial<Scene>
  if (type !== 'excalidraw') throw new Error('This file is not a canvas')
  return {
    // Two devices can have changed the two ends of a connection.
    elements: restoreElements(elements, null, { repairBindings: true }),
    files: files ?? {},
    appState: appState ?? {},
  }
}

export function writeScene({ elements, files, appState }: Scene) {
  window.EXCALIDRAW_EXPORT_SOURCE = 'Folio'
  return serializeAsJSON(getNonDeletedElements(elements), appState, files, 'local')
}

const padding = 8

/** The place that a drawing takes, if there is something. */
export function sceneBox({ elements }: Pick<Scene, 'elements'>): Box | null {
  const shown = getNonDeletedElements(elements)
  if (!shown.length) return null
  const [left, top, right, bottom] = getCommonBounds(shown)
  return {
    x: left - padding,
    y: top - padding,
    width: right - left + 2 * padding,
    height: bottom - top + 2 * padding,
  }
}

/** Draws everything in the light theme. The note changes the colors for the dark one. */
export async function drawScene({ elements, files }: Scene): Promise<Drawn | null> {
  const shown = getNonDeletedElements(elements)
  const box = sceneBox({ elements })
  if (!box) return null
  const picture = await exportScene({
    type: 'svg',
    data: { elements: shown, files },
    config: { canvasBackgroundColor: false, padding, skipInliningFonts: true, reuseImages: false },
  })
  placePictures(picture)
  // The file can come from anywhere, so nothing in it may run, load or lead somewhere.
  const svg = DOMPurify.sanitize(picture, {
    USE_PROFILES: { svg: true },
    FORBID_TAGS: ['a', 'style'],
    RETURN_DOM_FRAGMENT: true,
  })?.firstElementChild
  if (!(svg instanceof SVGSVGElement)) throw new Error('Cannot preview this canvas')
  return { svg, ...box }
}

/** A picture of everything on a canvas in the light theme, as sharp as it needs to be in this width. */
export async function sceneCanvas({ elements, files }: Scene, width: number) {
  const shown = getNonDeletedElements(elements)
  if (!shown.length) return null
  // A drawing never loads something from elsewhere.
  const own = Object.entries(files).filter(([, { dataURL }]) => /^data:image\//i.test(dataURL))
  return exportScene({
    type: 'canvas',
    data: { elements: shown, files: Object.fromEntries(own) },
    config: { canvasBackgroundColor: false, padding, scale: (all) => Math.min(3, (3 * width) / all) },
  })
}
