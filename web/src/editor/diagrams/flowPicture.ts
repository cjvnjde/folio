import type { LayoutModel, Point, Side, Size } from '@mermaid-js/core/layout'
import type { Flowchart } from './flowchart'
import { cleanSvg } from '../parts/svgImage'

// Takes the drawing of a flowchart apart for the editor, so that every box and group is
// an image of its own that can move. Nothing of Mermaid's SVG goes into the page: the
// images are cleaned, and the arrows are only numbers and colors.

export type { Point, Side, Size }
export interface Rect extends Point, Size {}
export interface Part extends Rect {
  src: string
}
export interface GroupPart extends Part {
  /** The middle of its title. */
  title: Point
}
/** A line of an arrow, or its head. */
export interface Stroke {
  tag: 'path' | 'circle' | 'line' | 'polyline' | 'polygon'
  head: boolean
  attributes: Record<string, string>
}
export interface ArrowPart {
  id: string
  d: string
  strokes: Stroke[]
  start: Point
  end: Point
  middle: Point
  sides: { source: Side; target: Side }
  label?: Part
}
export interface FlowPicture {
  /** What Mermaid's drawing covers. */
  frame: Rect
  /** From the numbers in the arrows to the places of everything else. */
  shift: Point
  boxes: Map<string, Part>
  groups: Map<string, GroupPart>
  arrows: ArrowPart[]
  title?: Part
}

export const centerOf = ({ x, y, width, height }: Rect): Point => ({ x: x + width / 2, y: y + height / 2 })
/** Whether two things touch, or have less room than this between them. */
export const meet = (a: Rect, b: Rect, room = 0) =>
  a.x < b.x + b.width + room &&
  b.x < a.x + a.width + room &&
  a.y < b.y + b.height + room &&
  b.y < a.y + a.height + room
export const distance = ({ x, y, width, height }: Rect, to: Point) =>
  Math.hypot(Math.max(0, x - to.x, to.x - x - width), Math.max(0, y - to.y, to.y - y - height))

/** What a drawing covers without the empty room around it. */
export function boundsOf({ boxes, groups, arrows, title }: FlowPicture): Rect {
  const all: Rect[] = [...boxes.values(), ...groups.values(), ...arrows.flatMap(({ label }) => label ?? [])]
  if (title) all.push(title)
  if (!all.length) return { x: 0, y: 0, width: 0, height: 0 }
  const x = Math.min(...all.map((one) => one.x)),
    y = Math.min(...all.map((one) => one.y))
  return {
    x,
    y,
    width: Math.max(...all.map((one) => one.x + one.width)) - x,
    height: Math.max(...all.map((one) => one.y + one.height)) - y,
  }
}

export interface Picked {
  kind: 'box' | 'arrow' | 'group'
  id: string
}

/** The innermost group at a point. */
export function groupAt(groups: ReadonlyMap<string, Rect>, at: Point) {
  const [inner] = [...groups]
    .filter(([, group]) => distance(group, at) <= 0)
    .sort(([, one], [, other]) => one.width * one.height - other.width * other.height)
  return inner?.[0]
}

/** Whether a point of a group is where its title is. */
export const onTitle = ({ groups }: Pick<FlowPicture, 'groups'>, id: string, at: Point) =>
  at.y <= groups.get(id)!.title.y + 14

/**
 * The box or arrow at a point, or the closest one that is not farther away than this. Or
 * else the group that the point is in.
 */
export function closest({ boxes, arrows, groups, shift }: FlowPicture, at: Point, reach: number) {
  let best: Picked | null = null,
    least = reach
  const see = (kind: Picked['kind'], id: string, far: number) => {
    if (far >= least) return
    least = far
    best = { kind, id }
  }
  // A box wins over an arrow that is as close.
  for (const [id, box] of boxes) see('box', id, distance(box, at) - 1)
  for (const { id, d, label } of arrows) {
    if (label) see('arrow', id, distance(label, at))
    for (const { x, y } of trace(d)) see('arrow', id, Math.hypot(x + shift.x - at.x, y + shift.y - at.y))
  }
  const group = !best && groupAt(groups, at)
  return group ? { kind: 'group' as const, id: group } : (best as Picked | null)
}

const space = 'http://www.w3.org/2000/svg'

// Points along a line.
function trace(d: string) {
  const line = document.createElementNS(space, 'path')
  // The tests have no geometry.
  if (!line.getTotalLength) return []
  line.setAttribute('d', d)
  const long = line.getTotalLength()
  return Array.from({ length: Math.ceil(long / 6) + 1 }, (_, i) =>
    line.getPointAtLength(Math.min(long, i * 6)),
  )
}

// How much room an image has around its part, for lines and shadows.
export const ROOM = 10
/** How far the canvas reaches out around the picture, so that nothing moves when it opens. */
export const EDGE = 16
/** The size of a new box. */
export const newBox = { width: 152, height: 40 }
const MOST_IMAGES = 1000
const images = new Map<string, string>()

// The same part keeps its address, so nothing is loaded again while boxes move.
function image(svg: string) {
  let url = images.get(svg)
  if (!url) {
    url = 'data:image/svg+xml,' + encodeURIComponent(cleanSvg(svg))
    if (images.size >= MOST_IMAGES) images.clear()
    images.set(svg, url)
  }
  return url
}

const numbers = (text: string | null) => (text ?? '').split(/[ ,]+/).map(Number)
const round = (value: number) => String(Math.round(value * 100) / 100)

export function takeApart(svg: string, flow: Flowchart, layout: LayoutModel): FlowPicture {
  const inert = document.createElement('template')
  inert.innerHTML = svg
  const root = inert.content.firstElementChild!
  const [left, top, width, height] = numbers(root.getAttribute('viewBox'))
  const xml = new XMLSerializer()
  const text = document.createElementNS(space, 'svg')
  for (const name of ['font-family', 'font-size']) text.setAttribute(name, root.getAttribute(name) ?? '')
  const defs = [...root.querySelectorAll(':scope > defs')].map((node) => xml.serializeToString(node)).join('')

  function part(node: Element, area: Rect, own = area): Part {
    const copy = node.cloneNode(true) as Element
    copy.removeAttribute('transform')
    // A part that only moved is still the same image.
    for (const one of [copy, ...copy.querySelectorAll('*')])
      for (const [name, by] of [
        ['x', own.x],
        ['y', own.y],
      ] as const) {
        const value = one.getAttribute(name)
        if (value !== null && by) one.setAttribute(name, round(Number(value) - by))
      }
    const svg = text.cloneNode() as Element
    const [w, h] = [area.width + 2 * ROOM, area.height + 2 * ROOM].map(round)
    svg.setAttribute('viewBox', `${round(area.x - own.x - ROOM)} ${round(area.y - own.y - ROOM)} ${w} ${h}`)
    svg.setAttribute('width', w)
    svg.setAttribute('height', h)
    const fill = document.createElementNS(space, 'g')
    fill.setAttribute('fill', node.parentElement?.getAttribute('fill') ?? '#000')
    fill.append(copy)
    svg.innerHTML = defs
    svg.append(fill)
    return { ...area, src: image(xml.serializeToString(svg)) }
  }

  const boxes = new Map<string, Part>(),
    groups = new Map<string, GroupPart>()
  for (const node of root.querySelectorAll<SVGElement>('.node[data-id]')) {
    const { id = '' } = node.dataset
    const size = layout.nodes.get(id)
    if (!size || !flow.boxes.has(id)) continue
    const { x, y, width, height } = size
    // Its numbers count from its middle.
    const area = { x: -width / 2, y: -height / 2, width, height }
    boxes.set(id, { ...part(node, area, { ...area, x: 0, y: 0 }), x: x - width / 2, y: y - height / 2 })
  }
  for (const node of root.querySelectorAll<SVGElement>('.cluster[data-id]')) {
    const { id = '' } = node.dataset
    const size = layout.groups.get(id)
    if (!size) continue
    const { x, y, width, height, title } = size
    groups.set(id, { ...part(node, { x: x - width / 2, y: y - height / 2, width, height }), title })
  }
  // Places in the code count from where the first box was put, and a drawing from its
  // own corner.
  const [placed] = [...boxes].flatMap(([id, box]) => {
    const place = flow.placeOf(id)
    return place ? { x: place.x - box.x, y: place.y - box.y } : []
  })
  const shift = placed ?? { x: 0, y: 0 }
  const move = <P extends Point>(one: P): P => ({ ...one, x: one.x + shift.x, y: one.y + shift.y })
  const moved = (parts: Map<string, Part>) => new Map([...parts].map(([id, one]) => [id, move(one)]))

  const labels = new Map(
    [...root.querySelectorAll<SVGElement>('.edgeLabel[data-id]')].map((node) => [node.dataset.id, node]),
  )
  // What the arrows have in common.
  const common = stylesOf(root.querySelector('.edgePaths'))
  const arrows = [...root.querySelectorAll<SVGElement>('.edge[data-id]')].flatMap((node): ArrowPart[] => {
    const { id = '' } = node.dataset
    const route = layout.edges.get(id)
    const strokes = [...node.children].flatMap((one) => strokeOf(one, common))
    const d = strokes.find(({ head, tag }) => !head && tag === 'path')?.attributes.d
    if (!d || !route) return []
    const rect = labels.get(id)?.querySelector('rect')
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) =>
      Number(rect?.getAttribute(name)),
    )
    const label = rect ? move(part(labels.get(id)!, { x, y, width, height })) : undefined
    const { points, ports } = route
    return [
      {
        ...{ id, d, strokes, label, sides: ports },
        start: move(drawnEnd(strokes, points[0])),
        end: move(drawnEnd(strokes, points.at(-1)!)),
        middle: label ? centerOf(label) : move(halfway(points)),
      },
    ]
  })
  const title = top < 0 && root.querySelector(':scope > .flowchartTitleText')
  const frame = move({ x: left, y: top, width, height })
  return {
    ...{ frame, shift, arrows, boxes: moved(boxes) },
    groups: new Map([...groups].map(([id, one]) => [id, { ...move(one), title: move(one.title) }])),
    title: title ? move(part(title, { x: left, y: top, width, height: -top })) : undefined,
  }
}

function halfway(points: Point[]) {
  const parts = points.slice(1).map((to, i) => ({ to, from: points[i] }))
  const long = ({ from, to }: (typeof parts)[number]) => Math.hypot(to.x - from.x, to.y - from.y)
  let left = parts.reduce((sum, one) => sum + long(one), 0) / 2
  for (const one of parts) {
    const { from, to } = one,
      length = long(one)
    if (length && left <= length)
      return {
        x: from.x + ((to.x - from.x) * left) / length,
        y: from.y + ((to.y - from.y) * left) / length,
      }
    left -= length
  }
  return { x: points[0].x, y: points[0].y }
}

// Where an arrow is drawn to end. It can be beside where it was laid out to, because
// that is on the box around a slanted shape.
function drawnEnd(strokes: Stroke[], { x, y }: Point): Point {
  const ends = strokes.flatMap(({ attributes: { d = '' } }) => {
    const points = [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)(?=[A-Z]|$)/g)].map(([, x, y]) => ({ x: +x, y: +y }))
    return points.length ? [points[0], points.at(-1)!] : []
  })
  const far = (one: Point) => Math.hypot(one.x - x, one.y - y)
  // The tip of a head is further out than the line that it is on.
  const [best] = ends.toSorted((one, two) => far(one) - far(two))
  return best && far(best) < 80 ? best : { x, y }
}

const shapes: Record<Stroke['tag'], string[]> = {
  path: ['d'],
  circle: ['cx', 'cy', 'r'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
}
const styles = {
  stroke: 'stroke',
  fill: 'fill',
  'stroke-width': 'strokeWidth',
  'stroke-dasharray': 'strokeDasharray',
  'stroke-linecap': 'strokeLinecap',
}
const isShape = (value: string) => /^[-+\d.,\sA-Za-z]+$/.test(value)
const isStyle = (value: string) =>
  /^(?:#[\da-f]{3,8}|[a-z]+|[\d., ]+|(?:rgb|hsl)a?\([\d.,%\s/]+\))$/i.test(value)

function stylesOf(node: Element | null) {
  const found: Record<string, string> = {}
  for (const [name, property] of Object.entries(styles)) {
    const value = node?.getAttribute(name)
    if (value && isStyle(value)) found[property] = value
  }
  return found
}

function strokeOf(node: Element, common: Record<string, string>): Stroke[] {
  const tag = node.localName as Stroke['tag']
  if (!Object.hasOwn(shapes, tag)) return []
  const attributes = { ...common, ...stylesOf(node) }
  for (const name of shapes[tag]) {
    const value = node.getAttribute(name)
    if (value && isShape(value)) attributes[name] = value
  }
  return [{ tag, head: node.classList.contains('marker'), attributes }]
}
