import { CaptureUpdateAction, FONT_FAMILY, getStrokeWidthByKey, newElementWith } from '@excalidraw/excalidraw'
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { fillOf, inks, none, widths, type Width } from './whiteboardInks'

// How new things on a drawing look, and what is picked.

export interface Style {
  color: string
  filled: boolean
  width: Width
  dashed: boolean
  /** Whether lines look drawn by hand. */
  sketch: boolean
}

/** The same style, in the words of Excalidraw. */
const settings = ({ color, filled, width, dashed, sketch }: Style) =>
  ({
    currentItemStrokeColor: color,
    currentItemBackgroundColor: filled ? fillOf(color) : none,
    currentItemFillStyle: 'solid',
    currentItemStrokeWidthKey: width,
    currentItemStrokeStyle: dashed ? 'dashed' : 'solid',
    currentItemRoughness: sketch ? 1 : 0,
    currentItemFontFamily: sketch ? FONT_FAMILY.Excalifont : FONT_FAMILY.Nunito,
  }) satisfies Partial<AppState>

// The next drawing goes on with what was chosen last.
let current: Style = { color: inks[0].line, filled: false, width: 'medium', dashed: false, sketch: false }
export const startingStyle = () => settings(current)

const pickedOf = (api: ExcalidrawImperativeAPI) => {
  const { selectedElementIds: ids } = api.getAppState()
  return api.getSceneElements().filter(({ id }) => ids[id])
}

/** The style of what is picked, or that of the next thing. */
export function styleOf(api: ExcalidrawImperativeAPI): Style {
  const first = pickedOf(api).find(({ type }) => type !== 'image' && type !== 'frame')
  if (!first) return current
  return {
    color: first.strokeColor,
    filled: first.backgroundColor !== none,
    width: widths.find((width) => getStrokeWidthByKey(first.type, width) === first.strokeWidth) ?? 'medium',
    dashed: first.strokeStyle !== 'solid',
    sketch: first.roughness > 0,
  }
}

/** Changes what is picked, and how the next things look. */
export function restyle(api: ExcalidrawImperativeAPI, change: Partial<Style>) {
  current = { ...styleOf(api), ...change }
  const { color, filled, width, dashed, sketch } = current
  const picked = new Set(pickedOf(api).map(({ id }) => id))
  const restyled = (element: ExcalidrawElement) => {
    // The text in a box is an element of its own.
    const inside = element.type === 'text' && element.containerId && picked.has(element.containerId)
    if (inside) return change.color ? newElementWith(element, { strokeColor: color }) : element
    if (!picked.has(element.id)) return element
    return newElementWith(element, {
      ...((change.color || change.filled !== undefined) && {
        strokeColor: color,
        backgroundColor: filled ? fillOf(color) : none,
        fillStyle: 'solid',
      }),
      ...(change.width && { strokeWidth: getStrokeWidthByKey(element.type, width) }),
      ...(change.dashed !== undefined && { strokeStyle: dashed ? 'dashed' : 'solid' }),
      ...(change.sketch !== undefined && { roughness: sketch ? 1 : 0 }),
    })
  }
  api.updateScene({
    elements: picked.size ? api.getSceneElementsIncludingDeleted().map(restyled) : undefined,
    appState: settings(current),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  })
}
