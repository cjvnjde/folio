import type { Point, Rect } from './flowPicture'
import type { Border, Message, Sequence, Token } from './sequence'
import {
  Glide,
  make,
  matched,
  measure,
  rebuilt,
  type AreaPart,
  type Layout,
  type MessagePart,
} from './sequencePicture'

// The stage of an open sequence diagram: Mermaid's picture, and over each part of it an
// invisible one that can be picked and dragged.

export interface Picked {
  kind: 'person' | 'message' | 'note' | 'frame' | 'section'
  id: string
}
export const kindOf = ({ type }: Token): Picked['kind'] =>
  type === 'open' || type === 'close' ? 'frame' : type

/** A diagram that can change, and how it is drawn. */
export interface Drawn {
  seq: Sequence
  svg: string
  frame: Rect
  /** A part without a text that has the room for one, for the field. */
  roomFor?: string
}

/** What is under the pointer. */
export interface Hit {
  role: Picked['kind'] | 'line' | 'dot' | 'border' | 'grip' | 'stretch'
  id: string
  /** The end of a message, the side of a note, or the lower name of someone. */
  side?: 'from' | 'to' | 'left' | 'right' | 'foot'
  border?: Border
}
/** A place on the line of someone, for the circle that a new message starts from. */
export interface Dot {
  id: string
  slot: number
}

interface Marks {
  picked: Picked | null
  more: ReadonlySet<string>
}
/** What moved with the pointer and goes to its place from there. */
export interface Lifted {
  ids: string[]
  by: Point
}

const area = ({ x, y, width, height }: Rect, name = '', grow = 0) =>
  make('rect', {
    class: `sequence-area ${name}`.trim(),
    x: x - grow,
    y: y - grow,
    width: Math.max(0, width + 2 * grow),
    height: Math.max(0, height + 2 * grow),
  })

// The ring around what is picked, as far from it as around a box of a flowchart.
const RING = 4

export class SequenceStage {
  readonly svg: SVGSVGElement
  shown: (Drawn & { layout: Layout; about?: string }) | undefined
  /** How large the picture is on the screen. */
  zoom = 1
  /** Runs when the picture moves or gets another size, for what lies over it. */
  moved: (() => void) | undefined
  private readonly holder = make('g')
  private readonly over = make('g')
  private readonly live = make('g', { class: 'sequence-live' })
  private readonly glide = new Glide()
  private marks: Marks = { picked: null, more: new Set() }
  /** What of the picture is in view, while it changes. */
  private view: Rect | undefined
  /** The zoom that the parts over the picture were made for. */
  private painted = 0
  private isMoving = false

  constructor(private readonly zoomFor: (frame: Rect) => number) {
    this.svg = make('svg', { class: 'sequence-stage' }, this.holder, this.over, this.live)
  }

  /**
   * Shows a drawing. The parts that are being dragged stay faint, and the size stays as it is
   * for that long.
   */
  show(next: Drawn, marks: Marks, { held, from }: { held?: string[]; from?: Lifted } = {}) {
    const { shown, holder, over, live } = this
    const about = held?.[0] ?? marks.picked?.id
    const same = shown && matched(shown.seq, next.seq, shown.about, about)
    const before = shown && make('g', {}, ...holder.children, ...over.children)
    const picture = rebuilt(next.svg)
    holder.replaceChildren(picture)
    for (const name of ['font-family', 'font-size']) live.setAttribute(name, picture.getAttribute(name) ?? '')
    this.shown = { ...next, layout: measure(picture, next.seq), about }
    for (const id of held ?? []) this.nodeOf(id)?.classList.add('is-held')
    this.mark(marks)
    const start = this.view ?? next.frame,
      end = next.frame
    const lifted = from?.ids.flatMap((id) => [
      this.nodeOf(id),
      ...[...over.children].filter((one) => (one as SVGElement).dataset.id === id),
    ])
    this.glide.run(
      before,
      [holder, over],
      (id) => same?.get(id) ?? id,
      (t) => {
        if (!held) {
          const between = (name: keyof Rect) => start[name] + (end[name] - start[name]) * t
          const [x, y, width, height] = (['x', 'y', 'width', 'height'] as const).map(between)
          this.look({ x, y, width, height })
        }
        for (const node of lifted ?? [])
          if (t === 1) node?.removeAttribute('transform')
          else node?.setAttribute('transform', `translate(${from!.by.x * (1 - t)} ${from!.by.y * (1 - t)})`)
        // Circles and what the pointer can hit keep their size on the screen.
        if (t === 1 && !held && this.painted !== this.zoom) this.paint()
      },
    )
  }

  private look(view: Rect) {
    const { svg } = this
    this.view = view
    this.zoom = this.zoomFor(view)
    svg.setAttribute('viewBox', [view.x, view.y, view.width, view.height].join(' '))
    svg.setAttribute('width', String(view.width * this.zoom))
    svg.setAttribute('height', String(view.height * this.zoom))
    svg.style.setProperty('--zoom', String(this.zoom))
    this.moved?.()
  }
  /** Fits the picture into the room that there is now. */
  resize() {
    if (!this.shown || this.isMoving) return
    this.look(this.shown.frame)
    if (this.painted !== this.zoom) this.paint()
  }
  stop() {
    this.glide.stop()
  }
  /** Scrolls to what is picked. */
  reveal() {
    this.over.querySelector('.is-picked')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  /** The part of the picture for a token or for someone. */
  nodeOf(id: string) {
    const { layout } = this.shown!
    return (layout.parts.get(id) ?? layout.people.find((one) => one.id === id))?.node
  }
  pointAt({ x, y }: Point): Point {
    const { left, top } = this.svg.getBoundingClientRect()
    return { x: (x - left) / this.zoom + this.view!.x, y: (y - top) / this.zoom + this.view!.y }
  }
  /** A point of the picture, from the corner of the stage. */
  placeOf({ x, y }: Point): Point {
    const { view, zoom } = this
    return { x: (x - view!.x) * zoom, y: (y - view!.y) * zoom }
  }
  slotAt(y: number) {
    const { slots } = this.shown!.layout
    const far = (slot: number) => Math.abs(slots[slot] - y)
    return slots.reduce((best, _, slot) => (far(slot) < far(best) ? slot : best), 0)
  }
  hit(target: Element | null | undefined): Hit | undefined {
    const part = target?.closest<SVGElement>('[data-role]')
    if (!part || !this.shown) return
    const { role, border, side } = part.dataset
    return {
      role: role as Hit['role'],
      id: part.closest<SVGElement>('[data-id]')!.dataset.id!,
      side: side as Hit['side'],
      border: border === undefined ? undefined : (this.shown.seq.tokens[Number(border)] as Border),
    }
  }
  /** What is at a point of the screen. */
  hitAt({ x, y }: Point) {
    const found = document.elementsFromPoint?.(x, y) ?? []
    return this.hit(found.find((one) => this.svg.contains(one)))
  }
  /** The middle of a part's text. Someone has their name twice. */
  textOf({ kind, id }: Picked, atFoot = false): Point | undefined {
    const { layout, seq } = this.shown!
    const person = kind === 'person' ? layout.people.find((one) => one.id === id) : undefined
    const at = person ? (atFoot && person.foot) || person.head : layout.parts.get(id)?.label
    if (!at) return
    // Below a figure, and in the middle of a box.
    const isBelow = person && seq.person(id)?.kind !== 'box'
    return { x: at.x + at.width / 2, y: at.y + (isBelow ? at.height - 9 : at.height / 2) }
  }

  /* The parts over the picture */

  mark(marks: Marks) {
    this.marks = marks
    this.paint()
  }
  private paint() {
    const { shown, zoom } = this
    if (!shown) return
    const { seq, layout } = shown
    const { picked, more } = this.marks
    const px = 1 / zoom
    this.painted = zoom
    const isPicked = (kind: string, id: string) => (picked?.kind === kind && picked.id === id) || more.has(id)
    // Only one picked part has circles.
    const hasGrips = (kind: string, id: string) => isPicked(kind, id) && !more.size
    const part = (kind: Hit['role'], id: string, ...children: (Element | false)[]) =>
      make(
        'g',
        {
          class: `sequence-part is-${kind}${isPicked(kind, id) ? ' is-picked' : ''}`,
          'data-key': kind,
          'data-id': id,
          'data-role': kind,
        },
        ...children,
      )
    const ring = (own: Rect) => area(own, 'is-ring', RING * px)
    const strip = (token: Token, { x, width }: Rect, y: number) => {
      const made = area({ x, y: y - 7 * px, width, height: 14 * px }, 'is-border')
      Object.assign(made.dataset, { role: 'border', border: token.index })
      return made
    }
    // The lines of people go over a frame, but not over its corner and its title.
    const titled = (kind: 'frame' | 'section', id: string, ...children: (Element | false)[]) => {
      const made = part(kind, id, ...children)
      made.dataset.key = 'title'
      titles.push(made)
    }
    const frames: Element[] = [],
      titles: Element[] = [],
      others: Element[] = []

    for (const token of seq.tokens) {
      const at = layout.parts.get(token.id)
      if (!at) continue
      if (token.type === 'message')
        others.push(
          part('message', token.id, ...this.message(token, at as MessagePart, hasGrips('message', token.id))),
        )
      else {
        const own = at as AreaPart
        const tag = area(own.label, 'is-tag', 3 * px)
        if (token.type === 'note') {
          const grips = (['left', 'right'] as const).map((side) =>
            this.grip(
              'stretch',
              {
                x: own.x + (side === 'left' ? -RING * px : own.width + RING * px),
                y: own.y + own.height / 2,
              },
              side,
            ),
          )
          others.push(
            part('note', token.id, area(own), ring(own), ...(hasGrips('note', token.id) ? grips : [])),
          )
        } else if (token.type === 'open') {
          frames.push(part('frame', token.id, area(own), ring(own), strip(token, own, own.y)))
          if (own.tab) titled('frame', token.id, area(own.tab, 'is-tab'), tag)
        } else if (token.type === 'section') {
          const line = make('line', {
            ...{ class: 'sequence-halo', x1: own.x, x2: own.x + own.width, y1: own.y, y2: own.y },
          })
          frames.push(part('section', token.id, strip(token, own, own.y), line))
          titled('section', token.id, tag)
        } else {
          const end = strip(token, own, own.y + own.height)
          frames.push(make('g', { 'data-key': 'end', 'data-id': token.id }, end))
        }
      }
    }
    const lines = layout.people.map(({ id, x, top, bottom }) =>
      part('line', id, area({ x: x - 13 * px, y: top, width: 26 * px, height: Math.max(0, bottom - top) })),
    )
    const people = layout.people.map(({ id, head, foot }) => {
      const below = foot && area(foot)
      if (below) Object.assign(below.dataset, { role: 'person', side: 'foot' })
      return part('person', id, area(head), ring(head), !!below && below, !!foot && ring(foot))
    })
    // What is picked is on top, with its circles.
    const isOver = (node: Element) => Number(node.classList.contains('is-picked'))
    this.over.replaceChildren(
      ...frames,
      ...lines,
      ...titles,
      ...[...people, ...others].sort((one, other) => isOver(one) - isOver(other)),
    )
    if (!this.isMoving) this.dot()
  }
  private message({ from, to }: Message, at: MessagePart, hasGrips: boolean) {
    const px = 1 / this.zoom
    const { loop, y } = at
    const { people } = this.shown!.layout
    // The lines of the people stay free where a message ends, to pull a new one from there.
    const hit = loop
      ? area({ x: loop.x + 12 * px, y: loop.y - 4, width: loop.width, height: loop.height + 8 })
      : area({
          ...{ x: Math.min(at.from, at.to) + 13 * px, width: Math.abs(at.to - at.from) - 26 * px },
          ...{ y: y - 8 * px, height: 16 * px },
        })
    const halo = loop
      ? make('path', { class: 'sequence-halo', d: at.d })
      : make('line', { class: 'sequence-halo', x1: at.from, x2: at.to, y1: y, y2: y })
    const lineOf = (id: string) => people.find((one) => one.id === id)?.x ?? 0
    const grips = [
      this.grip('grip', loop ? { x: loop.x, y: loop.y + 2 } : { x: lineOf(from), y }, 'from'),
      this.grip('grip', loop ? { x: loop.x, y: loop.y + loop.height - 2 } : { x: lineOf(to), y }, 'to'),
    ]
    return [halo, hit, area(at.label, 'is-tag', 3 * px), ...(hasGrips ? grips : [])]
  }
  private grip(role: 'grip' | 'stretch' | 'dot', { x: cx, y: cy }: Point, side?: Hit['side']) {
    const { zoom } = this
    const reach = make('circle', { class: 'sequence-reach', cx, cy, r: 13 / zoom }),
      circle = make('circle', { cx, cy, r: 6 / zoom })
    return make(
      'g',
      { class: `sequence-grip is-${role}`, 'data-role': role, 'data-side': side },
      reach,
      circle,
    )
  }

  /** Shows the circle on the line of someone. Without a place, it is at the end of the picked one. */
  dot(at?: Dot) {
    const { layout } = this.shown!
    const { picked, more } = this.marks
    if (!at && picked?.kind === 'person' && !more.size) at = { id: picked.id, slot: layout.slots.length - 1 }
    const one = at && layout.people.find(({ id }) => id === at.id)
    if (!one) return this.live.replaceChildren()
    const { x } = one,
      y = layout.slots[at!.slot],
      r = 3.5 / this.zoom
    const dot = this.grip('dot', { x, y })
    Object.assign(dot.dataset, at)
    dot.append(make('path', { d: `M${x - r} ${y}h${2 * r}M${x} ${y - r}v${2 * r}` }))
    this.live.replaceChildren(dot)
  }
  /** The slot of the circle, while there is one. */
  get dotSlot() {
    const slot = (this.live.firstElementChild as SVGElement | null)?.dataset.slot
    return slot === undefined ? undefined : Number(slot)
  }

  /* While something is dragged */

  setMoving(isMoving: boolean) {
    this.isMoving = isMoving
    this.svg.classList.toggle('is-moving', isMoving)
    this.live.replaceChildren()
    for (const node of this.holder.querySelectorAll('.is-held, .is-pulled'))
      node.classList.remove('is-held', 'is-pulled')
  }
  /** Makes a copy of these parts that goes with the pointer. */
  lift(ids: string[]) {
    const copies = ids.flatMap((id) => (this.nodeOf(id)?.cloneNode(true) as Element | undefined) ?? [])
    // A frame is behind what is in it.
    const isFrame = (node: Element) => Number(node.classList.contains('seq-fragment'))
    copies.sort((one, other) => isFrame(other) - isFrame(one))
    for (const id of ids) this.nodeOf(id)?.classList.add('is-held')
    const lift = make('g', { class: 'sequence-lift' }, ...copies)
    this.live.replaceChildren(lift)
    return ({ x, y }: Point) => lift.setAttribute('transform', `translate(${x} ${y})`)
  }
  /** Shows where a message would go. */
  wire(...nodes: (Element | undefined | false)[]) {
    this.live.replaceChildren(make('g', { class: 'sequence-wire' }, ...nodes))
  }
}
