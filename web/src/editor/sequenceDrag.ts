import type { Point } from './flowPicture'
import {
  messageLine,
  type Border,
  type Change,
  type Note,
  type NotePlace,
  type Sequence,
  type Stroke,
} from './sequence'
import { make, type AreaPart, type Layout, type MessagePart, type PersonPart } from './sequencePicture'
import { kindOf, type Drawn, type Hit, type Lifted, type Picked, type SequenceStage } from './sequenceStage'

// Dragging in a sequence diagram. Its only freedom is the order of things, so while
// something moves up or down, the code changes with it, and the picture shows what letting
// go would give.

/** What letting go of a message in the air would do. */
export interface Drop {
  /** Who gets its end. */
  to?: string
  /** Or where someone new comes in. */
  index?: number
}

interface Host {
  stage: SequenceStage
  /** Draws a change without making it. */
  draw: (change: Change) => Promise<Drawn>
  /** Shows a drawing while the drag goes on. */
  preview: (next: Drawn, picked: Picked, held?: string[]) => void
}

/** A reply is dotted, as people know it from other diagrams. */
export function replies(seq: Sequence, slot: number, from: string, to: string): { stroke?: Stroke } {
  const before = slot ? seq.tokens[slot - 1] : undefined
  const isReply =
    before?.type === 'message' &&
    before.from === to &&
    before.to === from &&
    from !== to &&
    before.stroke === 'solid'
  return isReply ? { stroke: 'dotted' } : {}
}

const nearest = <One>(all: readonly One[], far: (one: One) => number) =>
  all.reduce((best, one) => (far(one) < far(best) ? one : best))

export class SequenceDrag {
  /** What it changes, once it did. */
  result: Drawn | undefined
  drop: Drop | undefined
  readonly seq: Sequence
  readonly picked: Picked | null
  private readonly layout: Layout
  private readonly step: (() => void) | undefined
  private now: Point
  /** Where the lifted parts are, from where they were. */
  private by: Point | undefined
  private key = ''
  private wanted: (() => Change) | undefined
  private work: Promise<void> | undefined
  private isOver = false

  constructor(
    private readonly host: Host,
    readonly base: Drawn & { layout: Layout },
    readonly hit: Hit,
    /** Where a new message goes. */
    readonly slot: number,
    private readonly start: Point,
  ) {
    const { role, id, side, border } = hit
    this.seq = base.seq
    this.layout = base.layout
    this.now = start
    const token = this.seq.get(id)
    this.picked = border
      ? { kind: kindOf(border), id: border.id }
      : role === 'line' || role === 'dot'
        ? null
        : token
          ? { kind: kindOf(token), id }
          : { kind: 'person', id }
    host.stage.setMoving(true)
    if (border) this.step = this.shift(border)
    else if (role === 'person') this.step = this.carryPerson(id)
    else if (role === 'line' || role === 'dot') this.step = this.pull(id)
    else if (role === 'grip' && token?.type === 'message')
      this.step = this.pull(side === 'from' ? token.to : token.from, side)
    else if (role === 'stretch' && token?.type === 'note') this.step = this.stretch(token, side === 'left')
    else if (token && role !== 'section') this.step = this.carry(id)
  }

  /** Whether it scrolls the page at its edges. */
  get isVertical() {
    return !!this.hit.border || ['message', 'note', 'frame'].includes(this.hit.role)
  }
  move(now: Point) {
    this.now = now
    this.step?.()
  }
  /** Ends the drag, once the last change is drawn. */
  async end() {
    await this.work
    this.isOver = true
    this.host.stage.setMoving(false)
  }
  cancel() {
    this.isOver = true
    this.host.stage.setMoving(false)
  }

  /** Where the lifted parts were let go, from the place that they have now. */
  get lifted(): Lifted | undefined {
    const { by, picked, result, layout } = this
    const at = result?.seq.focused
    if (!by || !picked) return
    const now = this.host.stage.shown!.layout
    if (picked.kind === 'person') {
      const [was, is] = [layout, now].map(({ people }) => people.find(({ id }) => id === picked.id)!.x)
      return { ids: [picked.id], by: { x: was + by.x - is, y: 0 } }
    }
    const id = at?.id ?? picked.id
    const seq = result?.seq ?? this.seq
    const was = layout.parts.get(picked.id)!,
      is = now.parts.get(id)!
    const x = picked.kind === 'note' ? (was as AreaPart).x + by.x - (is as AreaPart).x : 0
    return { ids: idsOf(seq, id), by: { x, y: was.top + by.y - is.top } }
  }

  /** Draws what a change would give, unless the one before gave the same. */
  private try(key: string, change: () => Change) {
    if (this.key === key) return
    this.key = key
    this.wanted = change
    this.work ??= this.follow().finally(() => (this.work = undefined))
  }
  private async follow() {
    while (this.wanted) {
      const { wanted, picked } = this
      this.wanted = undefined
      // What can't be drawn is no place to let go.
      const next = await this.host.draw(wanted()).catch(() => undefined)
      if (this.isOver) return
      if (!next || !picked) continue
      this.result = next
      const at = next.seq.focused
      const about = at ? { kind: kindOf(at), id: at.id } : picked
      const held = this.by && (picked.kind === 'person' ? [picked.id] : idsOf(next.seq, about.id))
      this.host.preview(next, about, held)
    }
  }

  /** Moves a message, a note or a frame up and down. A note goes to other people too. */
  private carry(id: string) {
    const { seq, layout } = this
    const moved = seq.span(id),
      [head] = moved
    const top = layout.rows[head.index].top,
      { bottom } = layout.rows[moved.at(-1)!.index]
    // It passes something when it covers the middle of that.
    const lead = Math.min((bottom - top) / 2, 18)
    const others = seq.tokens
      .filter((token) => !moved.includes(token))
      .map(({ index }) => ({ index, middle: (layout.rows[index].top + layout.rows[index].bottom) / 2 }))
    const put = this.host.stage.lift(idsOf(seq, id))
    const placeAt = head.type === 'note' ? this.notePlaces(head) : undefined
    return () => {
      const by = { x: placeAt ? this.now.x - this.start.x : 0, y: this.now.y - this.start.y }
      put(by)
      this.by = by
      const slot = others.filter(({ index, middle }) =>
        index < head.index ? middle < top + lead + by.y : middle < bottom - lead + by.y,
      ).length
      const place = placeAt?.(by.x)
      this.try(JSON.stringify([slot, place]), () => seq.move(id, slot, place))
    }
  }
  /** Finds the place for a note that is closest to where it was dragged. */
  private notePlaces({ id, place, people }: Note) {
    const { people: columns, parts } = this.layout
    const { x, width } = parts.get(id) as AreaPart
    const indexOf = (person: string) => columns.findIndex((one) => one.id === person)
    const wide = Math.abs(indexOf(people[0]) - indexOf(people.at(-1)!))
    const all: { x: number; to: NotePlace }[] = []
    for (const [i, column] of columns.entries()) {
      const other = columns.at(i + wide)
      if (wide && i + wide < columns.length)
        all.push({ x: (column.x + other!.x) / 2, to: { place: 'over', people: [column.id, other!.id] } })
      if (wide) continue
      const far = 30 + width / 2
      all.push({ x: column.x, to: { place: 'over', people: [column.id] } })
      all.push({ x: column.x + far, to: { place: 'right', people: [column.id] } })
      if (!i) all.push({ x: column.x - far, to: { place: 'left', people: [column.id] } })
    }
    return (dx: number) => {
      // A drag up or down is never quite straight.
      if (Math.abs(dx) < 24 || !all.length) return
      const { to } = nearest(all, (one) => Math.abs(one.x - x - width / 2 - dx))
      return to.place === place && to.people.join() === people.join() ? undefined : to
    }
  }
  /** Pulls a side of a note over more people, or fewer. */
  private stretch({ id, place, people }: Note, isLeft: boolean) {
    const { people: columns, parts } = this.layout
    const { x, width } = parts.get(id) as AreaPart
    const closest = (at: number) => columns.indexOf(nearest(columns, (one) => Math.abs(one.x - at)))
    const over =
      place === 'over'
        ? [people[0], people.at(-1)].map((person) => columns.findIndex((one) => one.id === person))
        : [closest(x + width / 2)]
    const [left, right] = [Math.min(...over), Math.max(...over)]
    return () => {
      const to = closest(this.now.x + (isLeft ? 30 : -30))
      const ends = isLeft ? [Math.min(to, right), right] : [left, Math.max(to, left)]
      const now = [...new Set(ends)].map((index) => columns[index].id)
      this.try(now.join(), () => this.seq.setNote(id, { place: 'over', people: now }))
    }
  }
  /** Moves a border of a frame, to take in more or less. */
  private shift(border: Border) {
    const { seq, layout } = this
    const own = layout.rows[border.index].top
    const rest = layout.rows.toSpliced(border.index, 1)
    const slots = seq.room(border).map((slot) => ({
      slot,
      y:
        slot === border.index
          ? own
          : ((rest[slot - 1]?.bottom ?? layout.first) + (rest[slot]?.top ?? layout.last)) / 2,
    }))
    return () => {
      const y = own + this.now.y - this.start.y
      const { slot } = nearest(slots, (one) => Math.abs(one.y - y))
      this.try(String(slot), () => seq.moveBorder(border, slot))
    }
  }
  /** Moves someone between the others. */
  private carryPerson(id: string) {
    const { seq, layout } = this
    const own = layout.people.find((one) => one.id === id)!
    const others = layout.people.filter((one) => one !== own)
    const put = this.host.stage.lift([id])
    return () => {
      const by = { x: this.now.x - this.start.x, y: 0 }
      put(by)
      this.by = by
      const index = others.filter(({ x }) => x < own.x + by.x).length
      this.try(String(index), () => seq.movePerson(id, index))
    }
  }

  /** Pulls a new message out of a line, or one end of a message to someone else. */
  private pull(still: string, side?: Hit['side']) {
    const { seq, layout, slot, hit } = this
    const { stage } = this.host
    const { people } = layout
    const one = people.find(({ id }) => id === still)!
    const token = side ? seq.get(hit.id) : undefined
    const y = token ? (layout.parts.get(token.id) as MessagePart).y : layout.slots[slot]
    if (token) stage.nodeOf(token.id)?.classList.add('is-pulled')
    let isAway = false
    return () => {
      const { x } = this.now
      const px = 1 / stage.zoom
      const closest = nearest(people, (other) => Math.abs(other.x - x))
      isAway ||= Math.abs(one.x - x) > REACH / 2
      const isNear = Math.abs(closest.x - x) < Math.max(REACH, 22 * px)
      const to = isNear && (closest !== one || isAway) ? closest : undefined
      const index = !to && isAway ? people.filter((other) => other.x < x).length : undefined
      this.drop = to || index !== undefined ? { to: to?.id, index } : undefined
      const { stroke } = token?.type === 'message' ? token : replies(seq, slot, still, to?.id ?? '')
      stage.wire(
        ...wireTo(one, to === one ? undefined : (to?.x ?? x), y, side === 'from', stroke === 'dotted'),
        ...(to ? [to.head, to.foot] : []).map(
          (at) =>
            at &&
            make('rect', {
              ...{ class: 'is-aim', x: at.x - 3 * px, y: at.y - 3 * px, rx: 8 },
              ...{ width: at.width + 6 * px, height: at.height + 6 * px },
            }),
        ),
        ...(index === undefined ? [] : ghostAt(x, layout)),
      )
    }
  }
}

// How close to the line of someone a message has to come.
const REACH = 60

const idsOf = (seq: Sequence, id: string) => [...new Set(seq.span(id).map((token) => token.id))]

// The line of a message from someone, or to them, and its head. Without an end it goes to
// themselves.
function wireTo({ x }: PersonPart, end: number | undefined, y: number, isEnd: boolean, isDotted: boolean) {
  const head = (tip: number, way: number) =>
    make('polygon', { points: `${tip},${y} ${tip - way * 10},${y - 5} ${tip - way * 10},${y + 5}` })
  if (end === undefined) {
    const d = `M${x},${y - 8}C${x + 60},${y - 18} ${x + 60},${y + 22} ${x + 4},${y + 12}`
    const tip = `${x + 2},${y + 12} ${x + 12},${y + 7} ${x + 12},${y + 17}`
    return [make('path', { d }), make('polygon', { points: tip })]
  }
  const way = end > x ? 1 : -1
  return [
    make('path', { d: `M${x} ${y}H${end}`, 'stroke-dasharray': isDotted ? '4 4' : undefined }),
    isEnd ? head(x, -way) : head(end, way),
  ]
}
/** Someone new who would come in there. */
function ghostAt(x: number, { people, last }: Layout) {
  const { y, height } = nearest(people, ({ top }) => top).head
  return [
    make('path', { class: 'is-thin', d: `M${x} ${y + height}V${last}` }),
    make('rect', { x: x - 75, y, width: 150, height, rx: 6 }),
  ]
}

/** The change that letting go of a message makes. */
export function dropped({ seq, hit, slot }: SequenceDrag, to: string, now = seq): Change {
  const { id, side } = hit
  return side === 'from' || side === 'to'
    ? now.setMessage(id, { [side]: to })
    : now.insert(slot, messageLine(id, to, '', replies(seq, slot, id, to)))
}
