import { DEFAULT_FONT_SIZE, arrayToMap, getStrokeWidthByKey } from '@excalidraw/common'
import {
  LinearElementEditor,
  getBoundTextElement,
  getNonDeletedElements,
  isArrowElement,
  isLinearElement,
  isTextElement,
} from '@excalidraw/element'
import type { ElementsMap, ExcalidrawElement } from '@excalidraw/element/types'
import type { Shape, ShapeKind } from '../../api'
import { inks, none, widths } from './whiteboardInks'

// What is on a canvas, in the words in which the assistant changes it (see whiteboardShapes.ts).

const kinds: Partial<Record<ExcalidrawElement['type'], ShapeKind>> = {
  rectangle: 'rect',
  ellipse: 'ellipse',
  diamond: 'diamond',
  text: 'text',
  arrow: 'arrow',
  line: 'line',
  freedraw: 'pen',
  image: 'image',
}
const round = Math.round

/** What an element covers before a rotation. The points of a path can be on any side of its first one. */
function boxOf(element: ExcalidrawElement) {
  const { x, y, width, height } = element
  if (!('points' in element)) return { x, y, width, height }
  const [left, top] = [0, 1].map((axis) => Math.min(...element.points.map((point) => point[axis])))
  return { x: x + left, y: y + top, width, height }
}

function shapeOf(element: ExcalidrawElement, all: ElementsMap, nameOf: (id: string) => string): Shape {
  const kind = kinds[element.type] ?? 'other'
  const { x, y, width, height } = boxOf(element)
  const shape: Shape = {
    id: nameOf(element.id),
    kind,
    x: round(x),
    y: round(y),
    width: round(width),
    height: round(height),
  }
  if (element.angle) shape.angle = round((element.angle * 180) / Math.PI)
  const label = isTextElement(element) ? element : getBoundTextElement(element, all)
  if (label) {
    shape.text = label.originalText
    if (label.fontSize !== DEFAULT_FONT_SIZE) shape.textSize = round(label.fontSize)
  }
  if (kind !== 'image') {
    const inkOf = ({ strokeColor }: ExcalidrawElement) => inks.find(({ line }) => line === strokeColor)?.id
    const ink = inkOf(element)
    if (ink && ink !== inks[0].id) shape.color = ink
    if (label && label.strokeColor !== element.strokeColor) shape.textColor = inkOf(label)
  }
  if (kind !== 'image' && kind !== 'text') {
    if (element.backgroundColor !== none) shape.filled = true
    const stroke = widths.find((width) => getStrokeWidthByKey(element.type, width) === element.strokeWidth)
    if (stroke && stroke !== 'medium') shape.stroke = stroke
    if (element.strokeStyle !== 'solid') shape.dashed = true
    if (element.roughness > 0) shape.sketch = true
  }
  if (isLinearElement(element)) {
    // A line that is drawn by hand can have hundreds.
    if (element.points.length <= 24)
      shape.points = LinearElementEditor.getPointsGlobalCoordinates(element, all).map((point) =>
        point.map((value) => round(value)),
      )
    if (element.roundness && element.points.length > 2) shape.curved = true
  }
  if (isArrowElement(element)) {
    if (element.startBinding) shape.from = nameOf(element.startBinding.elementId)
    if (element.endBinding) shape.to = nameOf(element.endBinding.elementId)
    const { startArrowhead: start, endArrowhead: end } = element
    if (start || !end) shape.heads = start ? (end ? 'both' : 'start') : 'none'
  }
  const group = element.groupIds.at(-1)
  if (group) shape.group = nameOf(group)
  return shape
}

/** All shapes from back to front, or only some. The text in a box belongs to the box. */
export function outline(
  elements: readonly ExcalidrawElement[],
  nameOf: (id: string) => string = (id) => id,
  only?: ReadonlySet<string>,
): Shape[] {
  const shown = getNonDeletedElements(elements)
  const all = arrayToMap(shown) as ElementsMap
  return shown
    .filter((element) => !(isTextElement(element) && element.containerId) && (!only || only.has(element.id)))
    .map((element) => shapeOf(element, all, nameOf))
}

interface Box {
  x: number
  y: number
  width: number
  height: number
}
const contains = (a: Box, b: Box) =>
  a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height
// Shapes can touch.
const overlaps = (a: Box, b: Box, slack = 2) =>
  a.x + slack < b.x + b.width &&
  b.x + slack < a.x + a.width &&
  a.y + slack < b.y + b.height &&
  b.y + slack < a.y + a.height

/** Whether a straight line goes through a box, by clipping it at the four sides. */
function crosses([ax, ay]: number[], [bx, by]: number[], { x, y, width, height }: Box) {
  let [from, to] = [0, 1]
  for (const [start, change, low, high] of [
    [ax, bx - ax, x, x + width],
    [ay, by - ay, y, y + height],
  ]) {
    if (!change) {
      if (start <= low || start >= high) return false
      continue
    }
    const [enter, leave] = [(low - start) / change, (high - start) / change].sort((a, b) => a - b)
    from = Math.max(from, enter)
    to = Math.min(to, leave)
  }
  return from < to
}

const most = 12

/** What probably looks wrong about some shapes. A picture shows it too, but not every model sees well. */
export function problems(
  elements: readonly ExcalidrawElement[],
  touched: ReadonlySet<string>,
  nameOf: (id: string) => string,
): string[] {
  const found: string[] = []
  const shown = getNonDeletedElements(elements)
  const all = arrayToMap(shown) as ElementsMap
  const solid = shown.filter(
    (element) => !('points' in element) && !element.angle && !(isTextElement(element) && element.containerId),
  )
  solid.forEach((one, at) => {
    for (const other of solid.slice(at + 1)) {
      if (!touched.has(one.id) && !touched.has(other.id)) continue
      const texts = isTextElement(one) && isTextElement(other)
      if (overlaps(one, other) && (texts || !(contains(one, other) || contains(other, one))))
        found.push(`${nameOf(one.id)} and ${nameOf(other.id)} overlap.`)
    }
  })
  for (const path of shown) {
    if (!isLinearElement(path)) continue
    const points = LinearElementEditor.getPointsGlobalCoordinates(path, all)
    const ends = isArrowElement(path) ? [path.startBinding?.elementId, path.endBinding?.elementId] : []
    for (const box of solid) {
      if (ends.includes(box.id) || !(touched.has(path.id) || touched.has(box.id))) continue
      // A box around everything is no obstacle.
      if (contains(box, boxOf(path)) || ends.some((id) => id && contains(box, all.get(id)!))) continue
      const inner = { x: box.x + 4, y: box.y + 4, width: box.width - 8, height: box.height - 8 }
      if (points.some((point, at) => at && crosses(points[at - 1], point, inner)))
        found.push(`${nameOf(path.id)} goes through ${nameOf(box.id)}.`)
    }
  }
  return found.length > most ? [...found.slice(0, most), `And ${found.length - most} more.`] : found
}
