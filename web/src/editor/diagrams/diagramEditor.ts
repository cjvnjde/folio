import type { EditorView } from '@codemirror/view'
import { createElement } from 'react'
import { forInputMethod } from '../../ui/inputMethod'
import { shortcutLetter } from '../../ui/shortcuts'
import { byHand, CanvasEditor, pointIn, type CanvasState } from './canvasEditor'
import { drawFlowchart, keepDiagram } from '../render/compile'
import { DiagramCanvas } from './DiagramCanvas'
import { OnlyCode } from './diagramCode'
import { isFlowchart } from './diagramKind'
import { DiagramMenu } from './DiagramMenu'
import { DiagramTools } from './DiagramTools'
import { changed, Flowchart, type Arrow, type Direction, type Edit, type Shape } from './flowchart'
import {
  boundsOf,
  centerOf,
  closest,
  distance,
  groupAt,
  meet,
  newBox,
  onTitle,
  takeApart,
  type FlowPicture,
  type Picked,
  type Point,
  type Rect,
} from './flowPicture'
import type { Opening, Press, Slot } from './openDiagram'
import { ahead, opposite, steps, type Side, type Sides } from './sides'

/** The text of a box, an arrow or a group that is being typed. */
export interface Typing extends Picked {
  /** The key that started it. */
  typed?: string
  /** Whether it belongs to the change before, such as a new box. */
  joins?: boolean
}
interface Moving {
  /** Where the boxes are now. */
  places: ReadonlyMap<string, Point>
  /** The boxes that are in another group now. */
  homes: ReadonlyMap<string, string>
  /** The group that they would come into. */
  into?: string
  /** The group that moves with its boxes, and where it is now. */
  group?: Point & { id: string }
  /** The lines that show which other box it is in line with. */
  guides: Partial<Point>
}

export interface DiagramState extends CanvasState {
  /** Nothing while its code has a mistake, or when it can only be changed there. */
  flow: Flowchart | null
  /** The last good picture. */
  picture: FlowPicture | null
  picked: Picked | null
  /** The other boxes that are picked together with that one. */
  more: ReadonlySet<string>
  typing: Typing | null
  moving: Moving | null
  /** Goes up when everything should fit in again. */
  fits: number
}

interface Drawing extends Pick<DiagramState, 'flow' | 'picture' | 'message'> {
  source: string
  dark: boolean
  /** The whole picture, for when the diagram is closed. */
  svg: string
}
/** A flowchart that can change, and how it is drawn. */
interface Drawn {
  flow: Flowchart
  picture: FlowPicture
}

async function drawing(source: string, dark: boolean, sides: Sides, signal: AbortSignal): Promise<Drawing> {
  const none = { source, dark, flow: null, picture: null, svg: '' }
  if (!isFlowchart(source)) return { ...none, message: 'Change this diagram in its code.' }
  try {
    const { svg, layout, parsed } = await drawFlowchart(source, dark, sides, signal)
    try {
      if (!layout) throw new OnlyCode('This flowchart has its own layout. Change it in its code.')
      const flow = new Flowchart(source, parsed)
      return { ...none, flow, picture: takeApart(svg, flow, layout), message: '', svg }
    } catch (error) {
      if (error instanceof OnlyCode) return { ...none, svg, message: error.message }
      throw error
    }
  } catch (error) {
    signal.throwIfAborted()
    return { ...none, message: (error as Error).message }
  }
}

let prepared: { key: string; drawing: Promise<Drawing>; picture?: FlowPicture | null } | undefined
/** Draws a flowchart that will probably be opened. */
export function prepare(source: string, dark: boolean) {
  const key = dark + source
  if (prepared?.key === key) return prepared.drawing
  const one = { key, drawing: drawing(source, dark, {}, new AbortController().signal) }
  prepared = one
  void one.drawing.then(({ picture, svg }) => {
    Object.assign(one, { picture })
    // It can be better the next time, such as when the renderer was busy.
    if (!svg && prepared === one) prepared = undefined
  })
  return one.drawing
}
/** Whether a point of a closed flowchart is surely not on a box. */
export function isBeside(source: string, dark: boolean, at: Point) {
  const picture = prepared?.key === dark + source && prepared.picture
  if (!picture) return false
  const point = pointIn(picture.frame, at)
  return ![...picture.boxes.values()].some((box) => distance(box, point) <= 0)
}

const isSame = (one: Picked | null, other: Picked | null) =>
  one?.kind === other?.kind && one?.id === other?.id

/**
 * Edits the open flowchart on a canvas. Every change is made in its Mermaid code, drawn
 * and read back before it goes into the note, as one step to undo.
 */
export class DiagramEditor extends CanvasEditor<DiagramState> {
  /** How large the canvas shows the boxes. */
  zoom = 1
  /** The point of the canvas at a point of the screen. */
  pointAt = (point: Point) => point
  // The sides of boxes that arrows were drawn to. The code has no place for them, so they
  // are forgotten when the diagram closes.
  private sides: Sides = {}
  private held: {
    id: string
    from: Rect
    /** All boxes that move, and where everything was. */
    boxes: string[]
    base: Map<string, Point>
    groups: ReadonlyMap<string, Rect>
    group: boolean
    drawing: boolean
  } | null = null
  private nudged = 0

  constructor(view: EditorView, slot: Slot, opening: Opening) {
    const empty = { flow: null, picture: null, picked: null, moving: null }
    super(view, slot, opening, { ...empty, more: none, fits: 0 })
  }

  protected async open() {
    const first = await prepare(this.source, this.dark)
    this.closing.signal.throwIfAborted()
    this.show(first)
    return !!first.flow
  }
  protected get frame() {
    return this.state.picture?.frame
  }
  protected tools() {
    return createElement(DiagramTools, { editor: this })
  }

  protected async refresh() {
    const { source, dark } = this
    const next = await drawing(source, dark, this.sides, this.closing.signal)
    // There can be a newer one to draw by now.
    if (source === this.source && dark === this.dark) this.show(next, true)
  }

  private show(next: Drawing, fits = false) {
    const { state, sides } = this
    const { flow, svg } = next
    const { picked, typing, more } = state
    this.set({
      flow,
      picture: next.picture ?? state.picture,
      // Without the canvas, a mistake shows in place of the picture.
      message: svg || this.isDrawn ? next.message : '',
      picked: flow && picked && !flow.has(picked) ? null : picked,
      more: flow && more.size ? new Set([...more].filter((id) => flow.boxes.has(id))) : more,
      typing: flow && typing && !flow.has(typing) ? null : typing,
      moving: null,
      fits: state.fits + Number(fits),
    })
    if (svg && !Object.keys(sides).length) keepDiagram(next.source, next.dark, svg)
    if (this.isDrawn && next.picture && next.source !== state.flow?.text) this.keepScale()
    if (flow && !this.element.parentElement) this.mount(createElement(DiagramCanvas, { editor: this }))
  }

  /** The canvas is there, with all of its images. */
  async ready() {
    if (this.isDrawn) return
    const { boxes, groups, arrows, title } = this.state.picture!
    const parts = [...boxes.values(), ...groups.values(), ...arrows.flatMap(({ label }) => label ?? [])]
    await Promise.all((title ? [...parts, title] : parts).map(({ src }) => decoded(src)))
    this.arrive()
  }

  protected resume(next: Opening) {
    const { flow, picture } = this.state
    if (!flow || !picture) return
    const [first] = flow.boxes.keys()
    if (next.isNew && first) return this.type({ kind: 'box', id: first, joins: true })
    const at = next.at && pointIn(picture.frame, next.at)
    const one = at ? closest(picture, at, 10 / this.zoom) : null
    this.pick(one)
    if (!one) return
    if (next.typing && (one.kind !== 'group' || onTitle(picture, one.id, at!))) this.type(one)
    else if (next.press && one.kind === 'box') this.hold(one.id, next.press)
  }

  // Gives a box to the mouse that is already pressed, or was only pressed for a moment.
  private hold(id: string, { from, at, held }: Press) {
    const node = [...this.element.querySelectorAll<HTMLElement>('.react-flow__node')].find(
      (one) => one.dataset.id === `box ${id}`,
    )
    const send = (target: EventTarget, type: string, { x: clientX, y: clientY }: Point) =>
      target.dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, view: window, buttons: 1, clientX, clientY }),
      )
    if (!node) return
    send(node, 'mousedown', from)
    // The first step is where React Flow sees that this isn't a click.
    send(window, 'mousemove', { x: from.x + 4, y: from.y })
    send(window, 'mousemove', at)
    // React Flow tells about the move a moment later.
    if (!held) setTimeout(() => send(window, 'mouseup', at), 50)
  }

  protected menuAt(event: MouseEvent) {
    const target = event.target as Element
    const [, kind, id] =
      /^(box|group) ([^]*)$/.exec(target.closest<HTMLElement>('.react-flow__node')?.dataset.id ?? '') ?? []
    const arrow = target.closest<SVGElement>('.diagram-arrow')?.dataset.id
    const one = id
      ? { kind: kind as 'box' | 'group', id }
      : arrow
        ? { kind: 'arrow' as const, id: arrow }
        : null
    if (this.state.flow && !(kind === 'box' && this.chosen().includes(id))) this.pick(one)
    const at = this.pointAt({ x: event.clientX, y: event.clientY })
    return createElement(DiagramMenu, { editor: this, at })
  }

  /* Changes. They are made one after the other. */

  private change(make: (now: Drawn) => Promise<void>) {
    this.finish?.()
    return this.enqueue(async () => {
      const { flow, picture } = this.state
      if (flow && picture && flow.text === this.source) await make({ flow, picture })
    })
  }

  // Makes a change that ends with a text to type.
  private changeAndType(make: (now: Drawn) => Promise<void>) {
    return this.expectText(this.change(make))
  }

  // The flowchart after a change, if that does what it should.
  private async after({ flow }: Drawn, edit: Edit, sides = this.sides) {
    const next = await this.redraw(changed(flow, edit), sides)
    if (!edit.fits(next.flow)) throw new Error(byHand)
    return next
  }
  private async redraw(text: string, sides: Sides) {
    const next = await drawing(text, this.dark, sides, this.closing.signal)
    if (!isDrawn(next)) throw new Error(byHand)
    return next
  }

  /** Puts a changed flowchart into the note and on the canvas. */
  private commit(next: Drawing & Drawn, { joins = false, sides = this.sides, fits = false } = {}) {
    if (!this.write(next.flow.text, joins)) return
    this.sides = sides
    this.show(next, fits)
  }

  /** Writes the text of a box, an arrow or a group. */
  readonly rename = (one: Typing, text: string) => {
    const { flow } = this.state
    if (!flow) return
    const edited = (flow: Flowchart) =>
      one.kind === 'box'
        ? flow.rename(one.id, text)
        : one.kind === 'group'
          ? flow.retitle(one.id, text)
          : flow.restyle(one.id, { label: text })
    const before = flow.text
    const edit = edited(flow)
    void this.writeFirst(before, changed(flow, edit), one.joins, async (early) => {
      const { flow, picture } = this.state
      if (!flow || !picture || (!early && flow.text !== this.source)) return
      const now = { flow, picture }
      let next = await this.after(now, early ? edit : edited(flow))
      if (one.kind === 'box') next = await this.settle(now, next, one.id)
      this.commit(next, { joins: early || one.joins })
    })
  }

  readonly reshape = (id: string, shape: Shape) =>
    this.change(async (now) =>
      this.commit(await this.settle(now, await this.after(now, now.flow.reshape(id, shape)), id)),
    )

  // A box whose size changes stays on the line it is on, and keeps its distance to the
  // box before it.
  private async settle({ flow, picture }: Drawn, next: Drawing & Drawn, id: string) {
    const was = picture.boxes.get(id),
      is = next.picture.boxes.get(id)
    if (!next.flow.free || !was || !is || (was.width === is.width && was.height === is.height)) return next
    const beside = flow.arrows.flatMap(({ from, to }) =>
      from === to
        ? []
        : from === id
          ? (picture.boxes.get(to) ?? [])
          : to === id
            ? (picture.boxes.get(from) ?? [])
            : [],
    )
    const left = beside.some((one) => one.x + one.width < was.x),
      right = beside.some((one) => one.x > was.x + was.width)
    const wider = is.width - was.width
    const x = was.x - (left && !right ? 0 : right && !left ? wider : wider / 2)
    const place = { x, y: was.y + (was.height - is.height) / 2 }
    return this.after(next, next.flow.place(new Map([[id, place]])))
  }

  readonly restyle = (id: string, wanted: Partial<Pick<Arrow, 'line' | 'head' | 'both'>>) =>
    this.change(async (now) => {
      const at = now.flow.arrows.findIndex((one) => one.id === id)
      const next = await this.after(now, now.flow.restyle(id, wanted))
      // Its name can be another one now.
      const { id: name } = next.flow.arrows[at]
      const { [id]: held, ...sides } = this.sides
      this.commit(next, { sides: held ? { ...sides, [name]: held } : this.sides })
      this.pick({ kind: 'arrow', id: name })
    })

  /** Takes away what is picked. The boxes of a group stay. */
  readonly remove = () => {
    const { picked } = this.state
    if (!picked) return
    const { kind, id } = picked
    const boxes = this.chosen()
    this.set({ typing: null })
    this.focus()
    return this.change(async (now) => {
      const { from, to } = now.flow.arrow(id) ?? {}
      const gone = new Set([...boxes, id])
      // Others between the same boxes get the name of an arrow.
      const sides = Object.fromEntries(
        Object.entries(this.sides).filter(([name]) => {
          const other = now.flow.arrow(name)
          if (!other) return false
          return kind === 'arrow'
            ? other.from !== from || other.to !== to
            : !gone.has(other.from) && !gone.has(other.to)
        }),
      )
      let next = now as Drawing & Drawn
      if (kind === 'box') {
        for (const box of boxes) next = await this.after(next, next.flow.removeBox(box), sides)
        next = await this.withoutEmpty(now, next, sides)
      } else {
        const edit = kind === 'group' ? now.flow.ungroup(id) : now.flow.removeArrow(id)
        next = await this.after(now, edit, sides)
      }
      this.commit(next, { sides })
    })
  }

  // A group that has lost its last box goes away too.
  private async withoutEmpty(before: Drawn, next: Drawing & Drawn, sides = this.sides) {
    const empty = ({ flow }: Drawn) => [...flow.groups.keys()].filter((id) => !flow.inside(id).length)
    const known = empty(before).map((id) => before.flow.nameOf(id))
    for (;;) {
      const id = empty(next).find((id) => !known.includes(next.flow.nameOf(id)))
      if (id === undefined) return next
      next = await this.after(next, next.flow.ungroup(id), sides)
    }
  }

  /** Puts a group around what is picked, or adds one with a new box, and names it. */
  readonly group = (spot?: Point) => {
    const { picked } = this.state
    const boxes = spot ? [] : this.chosen()
    return this.changeAndType(async (now) => {
      const { flow } = now
      if (boxes.length) {
        const { id, ...edit } = flow.wrap(boxes, 'Group')
        this.commit(await this.withoutEmpty(now, await this.after(now, edit)))
        return this.type({ kind: 'group', id, joins: true })
      }
      const parent = spot ? groupAt(now.picture.groups, spot) : picked?.kind === 'group' ? picked.id : ''
      const { id, box, ...edit } = flow.growGroup('Group', 'square', 'New', parent)
      let next = await this.after(now, edit)
      if (spot || flow.free) next = await this.putAt(now, next, box, spot ?? spotIn(now, parent))
      this.commit(next)
      this.type({ kind: 'group', id, joins: true })
    })
  }

  /** Puts a box into a group, or out of all groups with ''. */
  readonly regroup = (id: string, group: string) =>
    this.change(async (now) => {
      const next = await this.after(now, now.flow.regroup(new Map([[id, group]])))
      this.commit(await this.withoutEmpty(now, next))
    })

  // Puts a new box somewhere. Every other one stays where it was.
  private putAt(before: Drawn, next: Drawing & Drawn, id: string, spot: Point, sides = this.sides) {
    const { width, height } = next.picture.boxes.get(id)!
    const place = { x: spot.x - width / 2, y: spot.y - height / 2 }
    return this.after(next, next.flow.place(placesOf(before).set(id, place)), sides)
  }

  /** Lets Mermaid place everything, in this direction or the last one. */
  readonly arrange = (direction?: Direction) =>
    this.change(async (now) => {
      const edit = now.flow.arrange(direction ?? now.flow.direction)
      this.commit(await this.after(now, edit, {}), { sides: {}, fits: true })
    })

  /**
   * Adds a box with its text open for typing, and an arrow to it. With a place for its
   * middle, every box stays where it is from now on.
   */
  private async add(
    now: Drawn,
    shape: Shape,
    { from, spot, held, home }: { from?: string; spot?: Point; held?: Sides[string]; home?: string } = {},
  ) {
    const { id, ...edit } = now.flow.grow(from, shape, 'New', home)
    let next = await this.after(now, edit)
    let { sides } = this
    const arrow = held && next.flow.arrows.findLast((one) => one.from === from && one.to === id)
    if (arrow) sides = { ...sides, [arrow.id]: held }
    if (spot) next = await this.putAt(now, next, id, spot, sides)
    this.commit(next, { sides })
    this.type({ kind: 'box', id, joins: true })
  }

  /** Adds a box somewhere, or at the end of an arrow. It belongs to the group there. */
  readonly addAt = (spot: Point, shape: Shape = 'square', from?: string, held?: Sides[string]) =>
    this.changeAndType((now) => {
      const { flow, picture } = now
      const home = flow.groups.size ? (groupAt(picture.groups, spot) ?? '') : undefined
      return this.add(now, shape, { from, spot: { ...spot, ...this.align(spot) }, held, home })
    })

  /**
   * Adds the next box on one side of another. Mermaid places it, unless it goes to another
   * side or boxes were moved.
   */
  readonly addNext = (from: string, side?: Side, shape: Shape = 'square') =>
    this.changeAndType(async (now) => {
      const { flow, picture } = now
      const usual = ahead[flow.direction]
      const to = side ?? usual
      if (!flow.free && to === usual) return this.add(now, shape, { from })
      const box = picture.boxes.get(from)!
      const [dx, dy] = steps[to],
        { x, y } = centerOf(box)
      const spot = {
        x: x + dx * (box.width / 2 + GAP + newBox.width / 2),
        y: y + dy * (box.height / 2 + GAP + newBox.height / 2),
      }
      const held = { source: to, target: opposite[to] }
      return this.add(now, shape, { from, spot: clear(picture, spot, dx ? [0, 1] : [1, 0]), held })
    })

  /** Adds a shape: after the picked box, in the picked group, or on its own. */
  readonly addShape = (shape: Shape) => {
    const { picked } = this.state
    if (picked?.kind === 'box') return this.addNext(picked.id, undefined, shape)
    const home = picked?.kind === 'group' ? picked.id : ''
    return this.changeAndType((now) =>
      this.add(now, shape, { home, spot: now.flow.free ? spotIn(now, home) : undefined }),
    )
  }

  readonly connect = (from: string, to: string, held?: Sides[string]) =>
    this.change(async (now) => {
      let next = await this.after(now, now.flow.connect(from, to))
      const { id } = next.flow.arrows.findLast((one) => one.from === from && one.to === to)!
      const sides = held ? { ...this.sides, [id]: held } : this.sides
      if (held) next = await this.redraw(next.flow.text, sides)
      this.commit(next, { sides })
      this.pick({ kind: 'arrow', id })
    })

  /** Moves one end of an arrow to another box, or to another side of the same one. */
  readonly redirect = (id: string, end: 'from' | 'to', box: string, side: Side) =>
    this.change(async (now) => {
      const arrow = now.flow.arrow(id)
      if (!arrow) return
      const { [id]: was, ...others } = this.sides
      const held = { ...was, [end === 'from' ? 'source' : 'target']: side }
      if (arrow[end] === box) {
        const sides = { ...others, [id]: held }
        return this.commit(await this.redraw(now.flow.text, sides), { sides })
      }
      const from = end === 'from' ? box : arrow.from,
        to = end === 'to' ? box : arrow.to
      const next = await this.after(now, now.flow.redirect(id, end === 'from' ? { from } : { to }), others)
      const { id: name } = next.flow.arrows.findLast((one) => one.from === from && one.to === to)!
      const sides = { ...others, [name]: held }
      this.commit(await this.redraw(next.flow.text, sides), { sides })
      this.pick({ kind: 'arrow', id: name })
    })

  /* Moving boxes. Mermaid draws the arrows again for each step. */

  readonly grab = (id: string, group: boolean) => {
    const { flow, picture } = this.state
    this.finish?.()
    const from = (group ? picture?.groups : picture?.boxes)?.get(id)
    if (!flow || !from) return
    if (group || !this.chosen().includes(id)) this.pick({ kind: group ? 'group' : 'box', id })
    this.held = {
      ...{ id, group, from, drawing: false },
      boxes: group ? flow.inside(id) : this.chosen(),
      base: placesOf({ picture: picture! }),
      groups: picture!.groups,
    }
  }

  readonly move = (id: string, { x, y }: Point) => {
    const { held } = this
    const { flow } = this.state
    if (held?.id !== id || !flow || this.waiting) return
    const { from, base, boxes, group } = held
    const places = new Map(base)
    const at = centerOf({ ...from, x, y })
    const guides = group ? {} : this.align(at, boxes)
    const to = { ...at, ...guides },
      start = centerOf(from)
    for (const box of boxes) {
      const place = base.get(box)
      if (place) places.set(box, rounded({ x: place.x + to.x - start.x, y: place.y + to.y - start.y }))
    }
    const homes = group ? new Map<string, string>() : this.homesAt(held, places)
    this.set({
      moving: { places, homes, guides, into: homes.get(id), group: group ? { id, x, y } : undefined },
    })
    void this.follow(held)
  }

  // A box belongs to the group that it is moved to, and to none outside of all groups. The
  // groups count as they were before, so that they don't run along. Only the last box of a
  // group takes it along.
  private homesAt({ boxes, groups }: NonNullable<typeof this.held>, places: Map<string, Point>) {
    const { flow, picture } = this.state
    const homes = new Map<string, string>()
    if (!flow?.groups.size) return homes
    for (const id of boxes) {
      const home = groupAt(groups, centerOf({ ...picture!.boxes.get(id)!, ...places.get(id)! })) ?? ''
      if (home !== flow.groupOf(id)) homes.set(id, home)
    }
    for (const group of flow.groups.keys()) {
      const inside = flow.inside(group)
      const stays = (id: string) => !homes.has(id) || flow.around(homes.get(id)!).includes(group)
      if (!inside.some(stays)) for (const id of inside) homes.delete(id)
    }
    return homes
  }

  private async follow(held: NonNullable<typeof this.held>) {
    if (held.drawing) return
    held.drawing = true
    let done: Moving['places'] | undefined
    while (this.held === held) {
      const { moving, flow } = this.state
      if (!moving || !flow || moving.places === done) break
      done = moving.places
      const { signal } = this.closing
      const text = changed(flow, flow.move(done, moving.homes))
      const next = await drawing(text, this.dark, this.sides, signal).catch(() => null)
      if (this.held === held && next?.picture) this.set({ picture: next.picture })
      await new Promise(requestAnimationFrame)
    }
    held.drawing = false
  }

  readonly drop = () => {
    const { moving } = this.state
    this.held = null
    if (!moving) return
    void this.enqueue(async () => {
      const { flow, picture } = this.state
      if (!flow || !picture) return
      this.commit(await this.after({ flow, picture }, flow.move(moving.places, moving.homes)))
    }).finally(() => this.set({ moving: null }))
  }

  // A box jumps in line with another one that is nearly in line with it.
  private align(at: Point, moved: string[] = []) {
    const lines: Partial<Point> = {}
    for (const axis of ['x', 'y'] as const) {
      let near = 7 / this.zoom
      for (const [name, box] of this.state.picture!.boxes) {
        const line = centerOf(box)[axis]
        const far = Math.abs(line - at[axis])
        if (moved.includes(name) || far >= near) continue
        near = far
        lines[axis] = line
      }
    }
    return lines
  }

  private nudge([dx, dy]: [number, number]) {
    const { flow, picked } = this.state
    const joins = performance.now() - this.nudged < 800
    this.nudged = performance.now()
    const boxes = picked?.kind === 'group' ? flow!.inside(picked.id) : this.chosen()
    void this.change(async (now) => {
      const places = placesOf(now)
      for (const id of boxes) {
        const { x, y } = places.get(id)!
        places.set(id, { x: x + dx, y: y + dy })
      }
      this.commit(await this.after(now, now.flow.place(places)), { joins })
    })
  }

  /* Selecting */

  /** The boxes that are picked. */
  readonly chosen = () => {
    const { picked, more } = this.state
    return picked?.kind === 'box' ? [picked.id, ...more] : []
  }

  /**
   * Picks a box, an arrow, a group or nothing. The canvas has the focus then, unless that
   * stays.
   */
  readonly pick = (picked: Picked | null, keepsFocus = false) => {
    if (this.state.typing && !isSame(this.state.typing, picked)) this.finish?.()
    this.set({ picked, more: none })
    if (!this.state.typing && !keepsFocus) this.focus()
  }
  /** Picks one more box, or lets go of it. */
  readonly pickMore = (id: string) => {
    this.finish?.()
    const boxes = this.chosen()
    const [first, ...more] = boxes.includes(id) ? boxes.filter((one) => one !== id) : [...boxes, id]
    this.set({ picked: first === undefined ? null : { kind: 'box', id: first }, more: new Set(more) })
    this.focus()
  }
  readonly type = (typing: Typing) => {
    // A change that the note didn't take has made nothing to name.
    if (isSame(this.state.typing, typing) || !this.state.flow?.has(typing)) return
    this.finish?.()
    this.set({ picked: { kind: typing.kind, id: typing.id }, more: none, typing })
  }
  readonly stopTyping = () => this.set({ typing: null })
  /** Picks something, or opens its text when it is the one that is picked. */
  readonly click = (one: Picked) => {
    const { picked, more } = this.state
    if (isSame(picked, one) && !more.size) this.type(one)
    else this.pick(one)
  }

  protected press(event: KeyboardEvent) {
    const { key, target } = event
    const { picked, more, big, flow } = this.state
    if (forInputMethod(event) || (target as Element).matches('textarea')) return
    const mod = event.metaKey || event.ctrlKey
    const way = ({ ArrowUp: 'top', ArrowDown: 'bottom', ArrowLeft: 'left', ArrowRight: 'right' } as const)[
      key
    ]
    const letter = shortcutLetter(event)
    if (mod && /^[zy]$/.test(letter)) this.undo(event.shiftKey || letter === 'y')
    else if (key === 'Escape') {
      if (picked) this.pick(null)
      else if (big) this.expand(false)
      else this.leave()
    } else if (!flow || !picked) return
    else if (key === 'Enter' && mod) {
      if (picked.kind === 'group') void this.addShape('square')
      else if (picked.kind === 'box') void this.addNext(picked.id)
    } else if (key === 'Enter' || key === 'F2') this.type(picked)
    else if (key === 'Delete' || key === 'Backspace') void this.remove()
    else if (way && picked.kind !== 'arrow') {
      const [dx, dy] = steps[way],
        far = event.shiftKey ? 32 : 8
      this.nudge([dx * far, dy * far])
    } else if (key.length === 1 && key !== ' ' && !mod && !event.altKey && !more.size)
      this.type({ ...picked, typed: key })
    else return
    event.preventDefault()
    event.stopPropagation()
  }
}

const none: ReadonlySet<string> = new Set()
// How far the next box is from the one before it.
const GAP = 60

const isDrawn = (one: Drawing): one is Drawing & Drawn => !!one.flow && !!one.picture
const rounded = ({ x, y }: Point) => ({ x: Math.round(x), y: Math.round(y) })
const placesOf = ({ picture }: Pick<Drawn, 'picture'>) =>
  new Map([...picture.boxes].map(([id, { x, y }]): [string, Point] => [id, { x, y }]))

// Where a new box goes that belongs to nothing: beside everything, or everything in a group.
function spotIn({ flow, picture }: Drawn, group = '') {
  const { x, y, width, height } = picture.groups.get(group) ?? boundsOf(picture)
  const inside = group ? 0 : 24
  const spot = /LR|RL/.test(flow.direction)
    ? { x: x + newBox.width / 2 + 24 - inside, y: y + height + newBox.height / 2 + inside }
    : { x: x + width + newBox.width / 2 + inside, y: centerOf({ x, y, width, height }).y }
  if (!group && !/LR|RL/.test(flow.direction)) spot.y = y + newBox.height / 2
  return clear(picture, spot, group && /LR|RL/.test(flow.direction) ? [0, 1] : [1, 0])
}

// The first free place for a new box, going to both sides from where it should be.
function clear({ boxes }: FlowPicture, spot: Point, [sx, sy]: [number, number]) {
  for (let i = 0; i < 40; i++) {
    const by = Math.ceil(i / 2) * (i % 2 ? 1 : -1)
    const at = {
      x: spot.x + sx * by * (newBox.width + 24),
      y: spot.y + sy * by * (newBox.height + 24),
    }
    const area = { ...newBox, x: at.x - newBox.width / 2, y: at.y - newBox.height / 2 }
    if (![...boxes.values()].some((one) => meet(area, one, 12))) return at
  }
  return spot
}

async function decoded(src: string) {
  const image = new Image()
  image.src = src
  // An image that can't be drawn doesn't keep the others from the page.
  await image.decode?.().catch(() => {})
}

export { DiagramEditor as Editor }
