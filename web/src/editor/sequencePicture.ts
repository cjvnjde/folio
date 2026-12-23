import type { Rect } from './flowPicture'
import type { Sequence, Token } from './sequence'

// The picture of an open sequence diagram is the one that Mermaid draws, so nothing moves
// when it opens or closes. Nothing of Mermaid's SVG goes into the page itself: the picture is
// made again out of known tags, numbers, colors and text.

const space = 'http://www.w3.org/2000/svg'
type Attributes = Record<string, string | number | undefined>

export function make<Tag extends keyof SVGElementTagNameMap>(
  tag: Tag,
  attributes: Attributes = {},
  ...children: (Element | undefined | false)[]
) {
  const node = document.createElementNS(space, tag)
  for (const [name, value] of Object.entries(attributes))
    if (value !== undefined) node.setAttribute(name, String(value))
  node.append(...children.filter((child) => !!child))
  return node
}

const shapes = {
  g: [],
  line: ['x1', 'y1', 'x2', 'y2'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  path: ['d'],
  polygon: ['points'],
  polyline: ['points'],
  text: ['x', 'y', 'dx', 'dy'],
  tspan: ['x', 'y', 'dx', 'dy'],
} as const
const looks = [
  ...[
    'fill',
    'fill-opacity',
    'stroke',
    'stroke-width',
    'stroke-dasharray',
    'stroke-linecap',
    'stroke-opacity',
  ],
  ...['opacity', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline'],
]
const isShape = (value: string) => /^[-+\d.,\sA-Za-z]*$/.test(value)
const isLook = (value: string) =>
  /^(?:#[\da-f]{3,8}|[a-z-]+|[-\d., ]+(?:px|em)?|(?:rgb|hsl)a?\([\d.,%\s/]+\))$/i.test(value)
const isShapeTag = (tag: string): tag is keyof typeof shapes => Object.hasOwn(shapes, tag)

// Mermaid's names of parts get a prefix, because the page has names of its own.
const nameOf = (node: Element) =>
  [...node.classList]
    .filter((name) => /^[\w-]+$/.test(name))
    .map((name) => 'seq-' + name)
    .join(' ')

function copy(node: Element): Element | undefined {
  const tag = node.localName
  if (!isShapeTag(tag)) return
  const attributes: Attributes = {}
  for (const name of shapes[tag]) {
    const value = node.getAttribute(name)
    if (value !== null && isShape(value)) attributes[name] = value
  }
  for (const name of looks) {
    const value = node.getAttribute(name)
    if (value !== null && isLook(value)) attributes[name] = value
  }
  const made = make(tag, { class: nameOf(node) || undefined, ...attributes })
  // The names of parts have the names of people in them, so they are only ever data.
  const { ast, id } = (node as SVGElement).dataset
  if (id !== undefined) made.dataset.id = id
  if (ast !== undefined) made.dataset.ast = ast
  if (node.hasAttribute('xml:space')) made.style.whiteSpace = 'pre'
  for (const child of node.childNodes)
    if (child instanceof Text) made.append(child.data)
    else if (child instanceof Element) made.append(copy(child) ?? '')
  return made
}

/** What Mermaid's drawing covers. */
export function frameOf(svg: string): Rect {
  const [x, y, width, height] = /viewBox="([^"]+)"/.exec(svg)![1].split(/[ ,]+/).map(Number)
  return { x, y, width, height }
}

/** Makes the picture out of Mermaid's SVG. */
export function rebuilt(svg: string) {
  const inert = document.createElement('template')
  inert.innerHTML = svg
  const root = inert.content.firstElementChild!
  const font = (name: string) => {
    const value = root.getAttribute(name)
    return value && /^[\w\s,"'-]+$/.test(value) ? value : undefined
  }
  const node = make('g', {
    class: 'sequence-picture',
    'font-family': font('font-family'),
    'font-size': font('font-size'),
  })
  for (const child of root.children) node.append(copy(child) ?? '')
  return node
}

/** Someone's line, with their name above and below it. */
export interface PersonPart {
  id: string
  node: SVGElement
  x: number
  top: number
  bottom: number
  head: Rect
  foot?: Rect
}
interface Part {
  node: SVGElement
  /** What it covers from top to bottom. */
  top: number
  bottom: number
  /** Where its text is, or would be. */
  label: Rect
}
export interface MessagePart extends Part {
  type: 'message'
  from: number
  to: number
  y: number
  /** What it covers when someone tells it themselves. */
  loop?: Rect
  /** Its line, for that case. */
  d?: string
}
export interface AreaPart extends Part, Rect {
  type: 'note' | 'frame' | 'section'
  /** The corner of a frame with its kind. */
  tab?: Rect
}

/** Where everything in a picture is. */
export interface Layout {
  people: PersonPart[]
  parts: Map<string, MessagePart | AreaPart>
  /** What each token covers from top to bottom. */
  rows: { top: number; bottom: number }[]
  /** Where something goes that comes into a slot. */
  slots: number[]
  /** Where the lines of people start and end. */
  first: number
  last: number
}

const number = (node: Element, name: string) => Number(node.getAttribute(name))
const areaOf = (node: Element): Rect => ({
  x: number(node, 'x'),
  y: number(node, 'y'),
  width: number(node, 'width'),
  height: number(node, 'height'),
})
const boxOf = (node: Element | null) => {
  if (!node) return
  const { x, y, width, height } = (node as SVGGraphicsElement).getBBox()
  return width > 1 ? { x, y, width, height } : undefined
}

/** Measures a picture that is on the page. */
export function measure(picture: SVGGElement, seq: Sequence): Layout {
  const all = (selector: string) =>
    [...picture.querySelectorAll<SVGElement>(selector)].map((node) => [node.dataset.id!, node] as const)
  const people = all('.seq-participant[data-id]')
    .flatMap(([id, node]): PersonPart[] => {
      const line = node.querySelector('.seq-actor-line')
      if (!line) return []
      const [x, top, bottom] = ['x1', 'y1', 'y2'].map((name) => number(line, name))
      const [head, foot] = ['.seq-actor-top', '.seq-actor-bottom'].map((name) => {
        const at = boxOf(node.querySelector(name))
        // A finger has to hit a small figure too.
        return at && { ...at, x: Math.min(at.x, x - 40), width: Math.max(at.width, 80) }
      })
      return [
        { id, node, x, top, bottom, head: head ?? { x: x - 40, y: top - 40, width: 80, height: 40 }, foot },
      ]
    })
    .sort((one, other) => one.x - other.x)

  const parts: Layout['parts'] = new Map()
  for (const [id, node] of all('.seq-message[data-id]')) {
    const line = node.querySelector('[class^=seq-messageLine]')
    if (!line) continue
    const loop = line.localName === 'line' ? undefined : (boxOf(line) ?? { x: 0, y: 0, width: 0, height: 0 })
    const [from, to] = loop ? [loop.x, loop.x] : [number(line, 'x1'), number(line, 'x2')]
    const y = loop ? loop.y + loop.height / 2 : number(line, 'y1')
    const text = boxOf(node.querySelector('.seq-messageText'))
    const label = text ?? { x: (from + to) / 2 - 18, y: (loop?.y ?? y) - 26, width: 36, height: 17 }
    const d = (loop && line.getAttribute('d')) ?? undefined
    const bottom = loop ? loop.y + loop.height : y + 5
    parts.set(id, { type: 'message', node, from, to, y, loop, d, label, top: label.y, bottom })
  }
  for (const [id, node] of [...all('.seq-note-over'), ...all('.seq-note-left'), ...all('.seq-note-right')]) {
    const area = areaOf(node.querySelector('rect')!)
    const { x, y, width, height } = area
    const label = { x: x + 6, y: y + 6, width: width - 12, height: height - 12 }
    parts.set(id, { type: 'note', node, ...area, top: y, bottom: y + height, label })
  }
  const title = (text: Element | null, { x, y, width }: Omit<Rect, 'height'>) =>
    boxOf(text) ?? { x: x + width / 2 + 12, y: y + 8, width: 40, height: 17 }
  for (const [id, node] of all('.seq-fragment[data-id]')) {
    const lines = [...node.querySelectorAll(':scope > .seq-loopLine')]
    const ends = (axis: 'x' | 'y') => lines.flatMap((line) => [1, 2].map((end) => number(line, axis + end)))
    const x = Math.min(...ends('x')),
      y = Math.min(...ends('y'))
    const width = Math.max(...ends('x')) - x,
      height = Math.max(...ends('y')) - y
    const tab = boxOf(node.querySelector('.seq-labelBox')) ?? { x, y, width: 50, height: 35 }
    const bottom = y + tab.height
    const label = title(node.querySelector(':scope > .seq-loopText'), { x, y, width })
    parts.set(id, { type: 'frame', node, x, y, width, height, top: y, bottom, label, tab })
    for (const section of node.querySelectorAll<SVGElement>('.seq-loopSection')) {
      const top = number(section.querySelector('line')!, 'y1')
      const label = title(section.querySelector('text'), { x, y: top, width })
      const area = { x, y: top, width, height: 0, top, bottom: top + 26 }
      parts.set(section.dataset.id!, { type: 'section', node: section, ...area, label })
    }
  }
  for (const [id, node] of all('.seq-rects [data-id]')) {
    const area = areaOf(node)
    const label = { x: area.x + area.width / 2 - 20, y: area.y, width: 40, height: 17 }
    parts.set(id, { type: 'frame', node, ...area, top: area.y, bottom: area.y + 4, label })
  }

  const first = people.length ? Math.min(...people.map(({ top }) => top)) : 0,
    last = Math.max(first, ...people.map(({ bottom }) => bottom))
  const rows = seq.tokens.map((token: Token) => {
    const part = parts.get(token.id)
    if (!part) return { top: first, bottom: first }
    if (token.type !== 'close' || part.type === 'message') return { top: part.top, bottom: part.bottom }
    const end = part.y + part.height
    return { top: end, bottom: end + 2 }
  })
  const slots = Array.from(
    { length: rows.length + 1 },
    (_, at) => ((rows[at - 1]?.bottom ?? first) + (rows[at]?.top ?? last)) / 2,
  )
  return { people, parts, rows, slots, first, last }
}

/* From one picture to the next */

const digits = /-?\d+(?:\.\d+)?/g
const moving = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'width', 'height', 'points', 'd']
const formOf = (value: string) => value.replace(digits, '#')
const isCalm = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const DURATION = 190

/** Lets everything in a picture start where it was in the one before. */
export class Glide {
  private frame = 0

  /** Takes the id that a part had before, and what else changes with each step from 0 to 1. */
  run(
    before: Element | undefined,
    next: readonly Element[],
    sameAs: (id: string) => string,
    also: (t: number) => void,
  ) {
    cancelAnimationFrame(this.frame)
    if (!before || isCalm() || document.hidden) return also(1)
    const steps = [...stepsBetween(before, next, sameAs), also]
    const go = (t: number) => steps.forEach((step) => step(t))
    go(0)
    let start: number | undefined
    const step = (now: number) => {
      start ??= now
      const t = Math.min(1, (now - start) / DURATION)
      go(1 - (1 - t) ** 3)
      if (t < 1) this.frame = requestAnimationFrame(step)
    }
    this.frame = requestAnimationFrame(step)
  }
  stop() {
    cancelAnimationFrame(this.frame)
  }
}

function stepsBetween(before: Element, next: readonly Element[], sameAs: (id: string) => string) {
  const steps: ((t: number) => void)[] = []
  const pair = (from: Element, to: Element) => {
    if (from.localName !== to.localName) return
    for (const name of moving) {
      const was = from.getAttribute(name),
        is = to.getAttribute(name)
      if (was === null || is === null || was === is || formOf(was) !== formOf(is)) continue
      const starts = was.match(digits)!.map(Number),
        ends = is.match(digits)!.map(Number)
      steps.push((t) => {
        let at = 0
        const between = () => {
          const value = starts[at] + (ends[at] - starts[at]) * t
          at++
          return String(Math.round(value * 100) / 100)
        }
        to.setAttribute(name, t === 1 ? is : is.replace(digits, between))
      })
    }
    if (from.children.length === to.children.length)
      for (const [at, child] of [...to.children].entries()) pair(from.children[at], child)
  }
  const keyed = '[data-ast], [data-key], .seq-activations > *'
  const keyOf = ({ dataset, classList }: SVGElement, id = dataset.id ?? '') =>
    `${dataset.key ?? /^seq-[a-z]+/.exec(classList[0] ?? '')?.[0]} ${id}`
  const old = new Map([...before.querySelectorAll<SVGElement>(keyed)].map((node) => [keyOf(node), node]))
  for (const node of next.flatMap((layer) => [...layer.querySelectorAll<SVGElement>(keyed)])) {
    const from = old.get(keyOf(node, sameAs(node.dataset.id ?? '')))
    if (from) pair(from, node)
    else {
      const opacity = node.getAttribute('opacity')
      steps.push((t) => {
        if (t < 1) node.setAttribute('opacity', String(t * t))
        else if (opacity === null) node.removeAttribute('opacity')
        else node.setAttribute('opacity', opacity)
      })
    }
  }
  return steps
}

/**
 * Which part of the diagram before is which one now: Mermaid's ids count, so they change. New
 * parts have ''. `was` and `is` are the part that a change was about.
 */
export function matched(before: Sequence, next: Sequence, was?: string, is?: string) {
  const found = new Map<string, string>()
  const free = new Set(before.tokens.filter(({ type }) => type !== 'close'))
  const like = (token: Token) =>
    JSON.stringify(
      token.type === 'message'
        ? [token.type, token.from, token.to, token.stroke, token.text]
        : [token.type, token.text, token.type === 'note' ? token.people : token.kind],
    )
  const pair = (id: string, fits: (one: Token) => boolean) => {
    const one = [...free].find(fits)
    if (!one) return
    found.set(id, one.id)
    free.delete(one)
  }
  const tokens = next.tokens.filter(({ type }) => type !== 'close')
  const each = (fits: (token: Token, one: Token) => boolean) => {
    for (const token of tokens) if (!found.has(token.id)) pair(token.id, (one) => fits(token, one))
  }
  // With one more part, the one that the change was about is new.
  if (was && is && next.tokens.length <= before.tokens.length) pair(is, ({ id }) => id === was)
  each((token, one) => like(token) === like(one))
  each((token, one) => token.id === one.id && token.type === one.type)
  for (const { id } of tokens) if (!found.has(id)) found.set(id, '')
  return found
}
