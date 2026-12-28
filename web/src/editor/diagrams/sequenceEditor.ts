import type { EditorView } from '@codemirror/view'
import { createElement } from 'react'
import { forInputMethod } from '../../ui/inputMethod'
import { shortcutLetter } from '../../ui/shortcuts'
import { byHand, CanvasEditor, pointIn, type CanvasState } from './canvasEditor'
import { drawSequence, keepDiagram } from '../render/compile'
import { OnlyCode } from './diagramCode'
import { isSequence } from './diagramKind'
import { EDGE, type Point } from './flowPicture'
import type { Opening, Press, Slot } from './openDiagram'
import { messageLine, Sequence, type Change, type FrameKind, type Message, type Person } from './sequence'
import { SequenceCanvas } from './SequenceCanvas'
import { dropped, replies, SequenceDrag } from './sequenceDrag'
import { SequenceMenu } from './SequenceMenu'
import { frameOf } from './sequencePicture'
import { kindOf, SequenceStage, type Drawn, type Hit, type Lifted, type Picked } from './sequenceStage'
import { SequenceTools } from './SequenceTools'
import './sequence.css'

/** The text of a part that is being typed. */
export interface Typing extends Picked {
  /** The key that started it. */
  typed?: string
  /** Whether it is the lower name of someone. */
  atFoot?: boolean
  /** Whether it belongs to the change before, such as a new message. */
  joins?: boolean
  /** What to type after it. */
  next?: Picked[]
}

export interface SequenceState extends CanvasState {
  /** Nothing while its code has a mistake, or when it can only be changed there. */
  seq: Sequence | null
  /** The last good picture. */
  picture: Drawn | null
  picked: Picked | null
  /** Everything that is picked, when that is more than one thing. */
  more: ReadonlySet<string>
  typing: Typing | null
}

interface Drawing extends Pick<SequenceState, 'seq' | 'picture' | 'message'> {
  source: string
  dark: boolean
}

async function drawing(change: Change, dark: boolean, signal: AbortSignal, mends = false): Promise<Drawing> {
  const none = { source: change.text, dark, seq: null, picture: null }
  if (!isSequence(change.text)) return { ...none, message: 'Change this diagram in its code.' }
  try {
    const { svg, parsed, source } = await drawSequence(change, dark, signal, mends)
    try {
      const seq = new Sequence(source.text, parsed, source.focus)
      return { ...none, source: seq.text, seq, picture: { seq, svg, frame: frameOf(svg) }, message: '' }
    } catch (error) {
      if (error instanceof OnlyCode) return { ...none, message: error.message }
      throw error
    }
  } catch (error) {
    signal.throwIfAborted()
    return { ...none, message: (error as Error).message }
  }
}

let prepared: { key: string; drawing: Promise<Drawing> } | undefined
/** Draws a sequence diagram that will probably be opened. */
export function prepare(source: string, dark: boolean) {
  const key = dark + source
  if (prepared?.key === key) return prepared.drawing
  const one = { key, drawing: drawing({ text: source, focus: -1 }, dark, new AbortController().signal) }
  prepared = one
  void one.drawing.then(({ picture }) => {
    // It can be better the next time, such as when the renderer was busy.
    if (!picture && prepared === one) prepared = undefined
  })
  return one.drawing
}
/** Only the canvas knows what is where, so any part of a closed diagram can be one to move. */
export const isBeside = () => false

const none: ReadonlySet<string> = new Set()
const isSame = (one: Picked | null, other: Picked | null) =>
  one?.kind === other?.kind && one?.id === other?.id
const isFinger = (event: PointerEvent) => event.pointerType === 'touch'

/** A press on the canvas, which can become a drag. */
interface Pressed {
  hit?: Hit
  slot: number
  at: Point
  pointer?: number
  /** How far it has to go to be a drag. */
  least: number
  isFinger: boolean
  adds: boolean
  events: AbortController
}

/**
 * Edits the open sequence diagram in Mermaid's own picture. Every change is made in its
 * code, drawn and read back before it goes into the note, as one step to undo.
 */
export class SequenceEditor extends CanvasEditor<SequenceState> {
  readonly stage = new SequenceStage((frame) => this.sizeFor(frame.width) ?? this.zoomFor(frame))
  private drag: SequenceDrag | undefined
  private pressed: Pressed | undefined
  override shown = () => this.stage.svg.getBoundingClientRect()

  constructor(view: EditorView, slot: Slot, opening: Opening) {
    super(view, slot, opening, { seq: null, picture: null, picked: null, more: none })
    this.closing.signal.addEventListener('abort', () => {
      this.pressed?.events.abort()
      this.stage.stop()
    })
  }

  protected async open() {
    const first = await prepare(this.source, this.dark)
    this.closing.signal.throwIfAborted()
    this.show(first)
    return !!first.seq
  }
  protected get frame() {
    return this.state.picture?.frame
  }
  protected tools() {
    return createElement(SequenceTools, { editor: this })
  }

  // Over the page it is never too small for a finger. The page of the canvas scrolls then.
  private sizeFor(width: number) {
    const room = this.element.clientWidth - 2 * PAGE_EDGE
    return this.state.big ? Math.max(0.8, Math.min(1, room / width)) : undefined
  }

  protected async refresh() {
    const { source, dark } = this
    this.release()
    const next = await drawing({ text: source, focus: -1 }, dark, this.closing.signal)
    // There can be a newer one to draw by now.
    if (source === this.source && dark === this.dark) this.show(next)
  }

  private show(next: Drawing, from?: Lifted) {
    const { state, stage } = this
    const { seq, picture, source, dark, message } = next
    const has = (one: Picked) => !seq || !!(one.kind === 'person' ? seq.person(one.id) : seq.get(one.id))
    this.set({
      seq,
      picture: picture ?? state.picture,
      // Without the canvas, a mistake shows in place of the picture.
      message: this.isDrawn || !message.startsWith('Line') ? message : '',
      picked: state.picked && has(state.picked) ? state.picked : null,
      more: [...state.more].every((id) => !seq || seq.get(id)) ? state.more : none,
      typing: state.typing && has(state.typing) ? state.typing : null,
    })
    if (picture) keepDiagram(source, dark, picture.svg)
    if (picture && stage.shown) stage.show(picture, this.state, { from })
    if (this.isDrawn && picture && source !== state.picture?.seq.text) {
      this.keepScale()
      // The closed picture has no more room around it from now on.
      Object.assign(this.start, { left: EDGE, top: EDGE, height: 0 })
    }
    if (picture && !this.element.parentElement) this.mount(createElement(SequenceCanvas, { editor: this }))
  }

  /** The canvas is there, and can be measured. */
  ready() {
    if (!this.stage.shown) this.stage.show(this.state.picture!, this.state)
    this.arrive()
  }

  protected resume(next: Opening) {
    const { seq } = this.state
    if (!seq) return
    const [first, ...others] = seq.people.map(({ id }): Picked => ({ kind: 'person', id }))
    if (next.isNew && first) return this.type({ ...first, joins: true, next: others })
    if (next.press) return this.hold(next.press)
    const at = next.at && this.stage.placeOf(pointIn(this.frame!, next.at))
    const { left, top } = this.stage.svg.getBoundingClientRect()
    const hit = at && this.stage.hitAt({ x: left + at.x, y: top + at.y })
    const one = hit ? partOf(hit) : null
    if (one && next.typing) this.type({ ...one, atFoot: hit?.side === 'foot' })
    else this.pick(one)
  }

  /* Changes. They are made one after the other. */

  private async draw(change: Change) {
    const { picture } = await drawing(change, this.dark, this.closing.signal, true)
    const isInOrder = ({ seq }: Drawn) => !change.order?.some((id, index) => seq.people[index]?.id !== id)
    // Whoever is named or created further down can't be moved to every place.
    if (!picture || !isInOrder(picture)) throw new Error(byHand)
    return picture
  }

  /**
   * Makes a change. What it was about is picked then, unless that says something else. A
   * change without a result does nothing.
   */
  private change(
    make: (seq: Sequence) => Change | undefined | Promise<Change | undefined>,
    then: (at: Picked | null) => void = this.pick,
  ) {
    this.finish?.()
    this.release()
    return this.enqueue(async () => {
      const { seq } = this.state
      const change = seq?.text === this.source ? await make(seq) : undefined
      if (change) this.commit(await this.draw(change), then)
    })
  }
  /** Puts a changed diagram into the note and on the canvas. */
  private commit(
    next: Drawn,
    then: (at: Picked | null) => void,
    { joins = false, from }: { joins?: boolean; from?: Lifted } = {},
  ) {
    const { seq } = next
    if (!this.write(seq.text, joins)) return
    const at = seq.focused
    // It is picked first, so that the picture knows what the change was about.
    const picked = at ? { kind: kindOf(at), id: at.id } : null
    this.state = { ...this.state, picked: picked ?? this.state.picked, more: none }
    this.show({ seq, picture: next, message: '', source: seq.text, dark: this.dark }, from)
    then(picked)
  }

  readonly textOf = ({ kind, id }: Picked) => {
    const { seq } = this.state
    if (kind === 'person') return seq?.person(id)?.label ?? ''
    return seq?.get(id)?.text ?? ''
  }
  /** Writes the text of a part. */
  readonly rename = (one: Typing, text: string) => {
    const { seq } = this.state
    if (!seq) return
    const before = seq.text
    void this.writeFirst(before, withText(seq, one, text).text, one.joins, async (early) => {
      const { seq, picked, typing } = this.state
      if (!seq || (!early && seq.text !== this.source)) return
      const change = withText(seq, one, text)
      const next = await this.draw({ ...change, focus: -1 })
      const renamed = <One extends Picked>(at: One | null) =>
        at && change.id && isSame(at, one) ? { ...at, id: change.id } : at
      const then = () => {
        this.set({ picked: renamed(picked), typing: renamed(typing) })
        if (change.id) this.stage.mark(this.state)
      }
      this.commit(next, then, { joins: early || one.joins })
    })
  }

  // Types the text of something new, as a part of the same change.
  private readonly name = (at: Picked | null) => at && this.type({ ...at, joins: true })
  private add(make: (seq: Sequence) => Change | undefined, then = this.name) {
    return this.expectText(this.change(make, then))
  }
  /** The slot after what is picked, or at the end. */
  private get slotAfter() {
    const { seq, picked } = this.state
    return picked && picked.kind !== 'person' ? seq!.after(picked.id) : seq!.tokens.length
  }
  // Someone's neighbor, or themselves.
  private beside(id: string) {
    const { people } = this.state.seq!
    const at = people.findIndex((one) => one.id === id)
    return (people[at + 1] ?? people[at - 1] ?? people[at]).id
  }

  /** Adds a message with its text open for typing. */
  readonly addMessage = (slot: number, from: string, to = this.beside(from)) =>
    this.add((seq) => seq.insert(slot, messageLine(from, to, '', replies(seq, slot, from, to))))
  /** Adds the reply to the picked message, or one from the picked person. */
  readonly addNext = () => {
    const { seq, picked } = this.state
    const token = picked && seq?.get(picked.id)
    if (token?.type === 'message' && picked?.kind === 'message')
      return this.addMessage(this.slotAfter, token.to, token.from)
    const from = picked?.kind === 'person' ? picked.id : seq?.people[0]?.id
    if (from !== undefined) return this.addMessage(this.slotAfter, from)
  }
  /** Adds someone after the picked one, or at the end. */
  readonly addPerson = (kind = 'box', index?: number) => {
    const { seq, picked } = this.state
    const own = picked?.kind === 'person' ? seq!.people.findIndex(({ id }) => id === picked.id) : -1
    let id = ''
    return this.add(
      (seq) => {
        const change = seq.addPerson(index ?? (own < 0 ? seq.people.length : own + 1), { label: 'New', kind })
        id = change.id
        return change
      },
      () => this.name({ kind: 'person', id }),
    )
  }
  /** Adds a note to what is picked, or to the last message. */
  readonly addNote = () => {
    const { seq, picked } = this.state
    const token = picked?.kind === 'person' ? undefined : picked && seq!.get(picked.id)
    const last = picked ? token : seq!.tokens.findLast(({ type }) => type === 'message')
    const order = seq!.people.map(({ id }) => id)
    const about =
      picked?.kind === 'person' ? [picked.id] : last?.type === 'message' ? [last.from, last.to] : []
    const people = order.filter((id) => about.includes(id))
    const slot = this.slotAfter
    return this.add((seq) => {
      if (!order.length) return
      return seq.addNote(slot, { place: 'over', people: people.length ? people : order.slice(0, 1) })
    })
  }
  /** Puts a frame around what is picked, or adds one with a message in it. */
  readonly wrap = (kind: FrameKind = 'loop') => {
    const ids = this.chosen(),
      slot = this.slotAfter
    return this.add((seq) => {
      if (ids.length) return seq.wrap(ids, kind)
      const [from, to = from] = seq.people
      return from && seq.insert(slot, `${kind}\n  ${messageLine(from.id, to.id, 'New')}\nend`)
    })
  }
  readonly addPart = (id: string) => this.add((seq) => seq.addPart(id))
  readonly setKind = (id: string, kind: FrameKind) => this.change((seq) => seq.setKind(id, kind))
  readonly setMessage = (id: string, wanted: Partial<Pick<Message, 'stroke' | 'end'>>) =>
    this.change((seq) => seq.setMessage(id, wanted))
  readonly toggleBar = (id: string) => this.change((seq) => seq.toggleBar(id))
  readonly setPerson = (id: string, wanted: Pick<Person, 'kind'>) =>
    this.change(
      (seq) => {
        const change = seq.setPerson(id, wanted)
        id = change.id
        return change
      },
      () => this.pick({ kind: 'person', id }),
    )
  readonly toggleNumbers = () => {
    const { picked } = this.state
    return this.change(
      (seq) => seq.toggleNumbers(),
      () => this.pick(picked),
    )
  }
  /** Takes away what is picked. What is in a frame stays. */
  readonly remove = () => {
    const { picked, more } = this.state
    if (!picked) return
    const { kind, id } = picked
    this.set({ typing: null })
    return this.change(
      (seq) =>
        more.size
          ? seq.remove([...more])
          : kind === 'person'
            ? seq.removePerson(id)
            : kind === 'frame'
              ? seq.unwrap(id)
              : seq.remove([id]),
      () => this.pick(null),
    )
  }
  /** Moves what is picked by one place. */
  private nudge(way: string) {
    const { picked, more, seq } = this.state
    if (!picked || !seq || more.size) return
    const { kind, id } = picked
    const isSideways = way === 'Left' || way === 'Right',
      by = way === 'Left' || way === 'Up' ? -1 : 1
    if (kind === 'person') {
      const index = seq.people.findIndex((one) => one.id === id) + by
      if (!isSideways || !seq.people[index]) return
      return this.change(
        (seq) => seq.movePerson(id, index),
        () => this.pick(picked),
      )
    }
    if (isSideways) return
    return this.change((seq) => {
      const token = seq.get(id)!
      if (token.type === 'section') {
        const room = seq.room(token)
        const slot = room.at(room.indexOf(token.index) + by)
        return slot === undefined || (slot - token.index) * by < 0 ? undefined : seq.moveBorder(token, slot)
      }
      const slot = token.index + by
      return slot < 0 || slot + seq.span(id).length > seq.tokens.length ? undefined : seq.move(id, slot)
    })
  }

  /* Selecting */

  /** Everything that is picked and can be in a frame. */
  readonly chosen = () => {
    const { picked, more } = this.state
    if (more.size) return [...more]
    return picked && canWrap(picked) ? [picked.id] : []
  }
  readonly pick = (picked: Picked | null) => {
    if (this.state.typing && !isSame(this.state.typing, picked)) this.finish?.()
    this.set({ picked, more: none })
    this.stage.mark(this.state)
    if (!this.state.typing) this.focus()
  }
  /** Picks one more thing, or lets go of it. */
  private pickMore(one: Picked) {
    this.finish?.()
    const { seq } = this.state
    const all = this.chosen()
    const ids = all.includes(one.id) ? all.filter((id) => id !== one.id) : [...all, one.id]
    const last = ids.at(-1)
    this.set({
      picked: last === undefined ? null : { kind: kindOf(seq!.get(last)!), id: last },
      more: ids.length > 1 ? new Set(ids) : none,
    })
    this.stage.mark(this.state)
    this.focus()
  }
  readonly type = (typing: Typing) => {
    if (isSame(this.state.typing, typing)) return
    this.finish?.()
    // The colors of a frame from the code are no text.
    const { seq } = this.state
    const token = seq?.get(typing.id)
    if (typing.kind === 'frame' && token?.type === 'open' && token.kind === 'rect') return
    const atFoot = typing.atFoot ?? !this.isInView(typing)
    this.set({ picked: { kind: typing.kind, id: typing.id }, more: none, typing: { ...typing, atFoot } })
    this.stage.mark(this.state)
    this.makeRoom()
  }
  private isInView(one: Picked) {
    const at = this.stage.textOf(one)
    if (!at) return true
    const { top } = this.stage.svg.getBoundingClientRect()
    return top + this.stage.placeOf(at).y > this.top + 12
  }
  readonly stopTyping = () => {
    this.set({ typing: null })
    // The text is written first.
    queueMicrotask(() => this.makeRoom())
  }
  // Mermaid leaves no room for a text that isn't there. While it is typed there is some, so
  // that the field covers nothing.
  private makeRoom() {
    const wanted = () => {
      const { typing, seq } = this.state
      return typing && seq?.get(typing.id)?.text === '' ? typing : undefined
    }
    if (this.state.picture?.roomFor === wanted()?.id) return
    void this.enqueue(async () => {
      const { picture } = this.state,
        one = wanted()
      if (!picture || picture.roomFor === one?.id) return
      const { seq } = picture
      const { svg, frame } = await this.draw(
        one ? withText(seq, one, '\u200b') : { text: seq.text, focus: -1 },
      )
      if (this.state.picture !== picture) return
      this.set({ picture: { seq, svg, frame, roomFor: one?.id } })
      this.stage.show(this.state.picture, this.state)
    })
  }
  /** Goes on after a text was typed: with the next one, or with the next message. */
  readonly goOn = ({ next: [first, ...next] = [] }: Typing, withMod: boolean) => {
    if (first) this.type({ ...first, joins: true, next })
    else if (withMod) void this.addNext()
  }
  /** Picks the next part, or the one before, from top to bottom. */
  private step(by: number) {
    const { seq, picked } = this.state
    const all = [
      ...seq!.people.map(({ id }): Picked => ({ kind: 'person', id })),
      ...seq!.tokens
        .filter(({ type }) => type !== 'close')
        .map((token): Picked => ({ kind: kindOf(token), id: token.id })),
    ]
    const at = picked ? all.findIndex((one) => isSame(one, picked)) + by : by > 0 ? 0 : all.length - 1
    if (!all[at]) return false
    this.pick(all[at])
    this.stage.reveal()
    return true
  }

  protected menuAt(event: MouseEvent) {
    this.release()
    const { seq, more } = this.state
    const hit = seq ? this.stage.hit(event.target as Element) : undefined
    const one = hit ? partOf(hit) : null
    if (seq && !(one && more.has(one.id))) this.pick(one)
    const at = this.stage.shown && this.stage.pointAt({ x: event.clientX, y: event.clientY })
    return createElement(SequenceMenu, { editor: this, index: at ? this.columnAt(at.x) : 0 })
  }

  protected press(event: KeyboardEvent) {
    const { key } = event
    const { seq, picked, more, big } = this.state
    if (forInputMethod(event) || (event.target as Element).matches('textarea')) return
    const mod = event.metaKey || event.ctrlKey
    const letter = shortcutLetter(event)
    if (mod && /^[zy]$/.test(letter)) this.undo(event.shiftKey || letter === 'y')
    else if (key === 'Escape') {
      if (this.drag) this.release()
      else if (picked) this.pick(null)
      else if (big) this.expand(false)
      else this.leave()
    } else if (!seq || this.drag) return
    // At its ends, the focus goes on to what is around the diagram.
    else if (key === 'Tab' && !mod) {
      if (event.target !== this.element || !this.step(event.shiftKey ? -1 : 1)) return
    } else if (key === 'Enter' && mod) void this.addNext()
    else if (!picked) return
    else if (key === 'Enter' || key === 'F2') this.type(picked)
    else if (key === 'Delete' || key === 'Backspace') void this.remove()
    else if (key.startsWith('Arrow') && !mod && !event.altKey) void this.nudge(key.slice(5))
    else if (key.length === 1 && key !== ' ' && !mod && !event.altKey && !more.size)
      this.type({ ...picked, typed: key })
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  /* The mouse and the finger */

  // How many people are on the left of a place.
  private columnAt(x: number) {
    return this.stage.shown!.layout.people.filter((one) => one.x < x).length
  }

  readonly hover = (event: PointerEvent) => {
    if (this.pressed || !this.state.seq || isFinger(event)) return
    const hit = this.stage.hit(event.target as Element)
    if (hit?.role === 'line') {
      const { y } = this.stage.pointAt({ x: event.clientX, y: event.clientY })
      this.stage.dot({ id: hit.id, slot: this.stage.slotAt(y) })
    } else if (hit?.role !== 'dot') this.stage.dot()
  }
  readonly unhover = () => {
    if (this.state.seq && !this.pressed) this.stage.dot()
  }
  readonly down = (event: PointerEvent) => {
    if (event.button || !event.isPrimary || !this.state.seq) return
    if ((event.target as Element).matches('textarea')) return
    this.finish?.()
    this.focus()
    this.follow({ x: event.clientX, y: event.clientY }, this.stage.hit(event.target as Element), event)
  }
  // Goes on with a mouse that was pressed on the closed diagram, or only for a moment.
  private hold({ from, at, held }: Press) {
    const pressed = this.follow(from, this.stage.hitAt(from))
    this.dragTo(pressed, at)
    if (!held) void this.up(pressed)
  }

  private follow(at: Point, hit?: Hit, event?: PointerEvent) {
    this.release()
    const { stage } = this
    const slot = hit?.role === 'dot' ? stage.dotSlot! : stage.slotAt(stage.pointAt(at).y)
    const isTouch = !!event && isFinger(event)
    const events = new AbortController()
    const pressed: Pressed = {
      ...{ hit, slot, at, events, isFinger: isTouch, pointer: event?.pointerId, least: isTouch ? 8 : 4 },
      adds: !!event && (event.shiftKey || event.metaKey || event.ctrlKey),
    }
    this.pressed = pressed
    const listen = (
      type: 'pointermove' | 'pointerup' | 'pointercancel',
      run: (event: PointerEvent) => void,
    ) =>
      window.addEventListener(
        type,
        (event) => {
          if (pressed.pointer === undefined || event.pointerId === pressed.pointer) run(event)
        },
        { signal: events.signal },
      )
    listen('pointermove', (event) => this.dragTo(pressed, { x: event.clientX, y: event.clientY }))
    listen('pointerup', () => void this.up(pressed))
    listen('pointercancel', () => this.release())
    return pressed
  }

  private dragTo(pressed: Pressed, at: Point) {
    const { stage } = this
    if (!this.drag) {
      const { hit, slot, least } = pressed
      // The last change is drawn first.
      if (!hit || this.waiting || Math.hypot(at.x - pressed.at.x, at.y - pressed.at.y) < least) return
      const host = {
        stage,
        draw: (change: Change) => this.draw(change),
        preview: (next: Drawn, picked: Picked, held?: string[]) => {
          this.set({ seq: next.seq, picked })
          stage.show(next, this.state, { held: held ?? [] })
        },
      }
      this.drag = new SequenceDrag(host, stage.shown!, hit, slot, stage.pointAt(pressed.at))
      this.set({ picked: this.drag.picked, more: none })
      stage.mark(this.state)
      this.scroll(this.drag, () => pressed.at)
    }
    pressed.at = at
    this.drag.move(stage.pointAt(at))
  }

  /** Ends a drag without its change. */
  private release() {
    const { drag, pressed } = this
    this.drag = undefined
    this.pressed = undefined
    pressed?.events.abort()
    if (!drag) return
    drag.cancel()
    this.set({ seq: drag.seq, picked: drag.picked })
    this.stage.show(drag.base, this.state)
  }

  private async up(pressed: Pressed) {
    const { drag } = this
    pressed.events.abort()
    if (this.pressed === pressed) this.pressed = undefined
    if (!drag) return this.click(pressed)
    const { drop, hit } = drag
    const job = this.enqueue(async () => {
      await drag.end()
      // Escape can come first.
      if (this.drag !== drag) return
      this.drag = undefined
      const { result, base, picked, lifted: from, drop } = drag
      if (drop) await this.land(drag)
      else if (result && result.seq.text !== base.seq.text)
        this.commit(result, (at) => this.pick(at ?? picked), { from })
      else {
        this.set({ seq: base.seq, picked })
        this.stage.show(base, this.state, { from })
      }
    })
    // Something new ends with its text. The end of a message that was moved doesn't.
    const isNew = drop && (drop.to === undefined || !hit.side)
    await (isNew ? this.expectText(job) : job)
  }

  // Lets go of a message at someone, or where someone new comes in.
  private async land(drag: SequenceDrag) {
    const { seq, drop, hit } = drag
    if (drop?.to !== undefined) {
      const next = await this.draw(dropped(drag, drop.to))
      return this.commit(next, hit.side ? this.pick : this.name)
    }
    const added = seq.addPerson(drop!.index!, { label: 'New' })
    const next = await this.draw(dropped(drag, added.id, (await this.draw(added)).seq))
    this.commit(next, (at) =>
      this.type({ kind: 'person', id: added.id, joins: true, next: hit.side || !at ? [] : [at] }),
    )
  }

  private last: { at: Point; time: number } | undefined
  private click({ hit, at, slot, adds, isFinger }: Pressed) {
    const { picked, more, seq } = this.state
    const { stage, last } = this
    const time = performance.now()
    const isSecond = !!last && time - last.time < 400 && Math.hypot(at.x - last.at.x, at.y - last.at.y) < 8
    this.last = isSecond ? undefined : { at, time }
    if (hit?.role === 'dot') return void this.addMessage(slot, hit.id)
    if (!hit) {
      this.pick(null)
      if (isSecond) this.addAt(stage.pointAt(at))
      return
    }
    const one = partOf(hit)
    if (adds && canWrap(one) && (!picked || canWrap(picked))) return this.pickMore(one)
    // The line of someone and the borders of frames are only there to be held.
    const hasText = hit.role !== 'line' && hit.role !== 'border'
    if (hasText && !more.size && isSame(picked, one) && seq)
      return this.type({ ...one, atFoot: hit.side === 'foot' })
    this.pick(one)
    // Without a mouse, a tap shows where the next message goes.
    if (hit.role === 'line' && isFinger) stage.dot({ id: hit.id, slot })
  }
  // Nobody wants someone new right beside a line or a text: that was a near miss.
  private addAt({ x, y }: Point) {
    const { people, parts } = this.stage.shown!.layout
    const px = 1 / this.stage.zoom
    const near = [...parts].find(([, { label }]) => {
      const dx = Math.max(0, label.x - x, x - label.x - label.width),
        dy = Math.max(0, label.y - y, y - label.y - label.height)
      return Math.hypot(dx, dy) < 16 * px
    })
    const token = near && this.state.seq!.get(near[0])
    if (token) this.type({ kind: kindOf(token), id: token.id })
    else if (people.every((one) => Math.abs(one.x - x) > 28 * px))
      void this.addPerson('box', this.columnAt(x))
  }

  // Goes on along the page while something is held at its edge.
  private scroll(drag: SequenceDrag, at: () => Point) {
    const { big } = this.state,
      { dom, scrollDOM } = this.view
    const page = big ? this.element.querySelector<HTMLElement>('.diagram-stage')! : scrollDOM
    const bars = this.bars(),
      area = dom.getBoundingClientRect()
    const top = big ? area.top + bars.top : this.top,
      bottom = area.bottom - bars.bottom
    const past = (at: number, start: number, end: number) => {
      const by = Math.min(0, at - start - 44) + Math.max(0, at - end + 44)
      return Math.max(-12, Math.min(12, by / 5))
    }
    const step = () => {
      if (this.drag !== drag) return
      const { x, y } = at()
      const [left, up] = [page.scrollLeft, page.scrollTop]
      if (big) page.scrollLeft += past(x, area.left, area.right)
      if (drag.isVertical) page.scrollTop += past(y, top, bottom)
      if (page.scrollLeft !== left || page.scrollTop !== up) drag.move(this.stage.pointAt(at()))
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }
}

/** The room beside the diagram when it covers the page, as in sequence.css. */
const PAGE_EDGE = 24

const withText = (seq: Sequence, { kind, id }: Picked, text: string) =>
  kind === 'person'
    ? seq.setPerson(id, { label: text })
    : kind === 'message'
      ? seq.setMessage(id, { text })
      : kind === 'note'
        ? seq.setNote(id, { text })
        : seq.setTitle(id, text)
/** What a hit is a part of. */
function partOf({ role, id, border }: Hit): Picked {
  if (border) return { kind: kindOf(border), id: border.id }
  if (role === 'line' || role === 'dot') return { kind: 'person', id }
  if (role === 'grip') return { kind: 'message', id }
  return { kind: role === 'stretch' ? 'note' : (role as Picked['kind']), id }
}
const canWrap = ({ kind }: Picked) => kind !== 'person' && kind !== 'section'

export { SequenceEditor as Editor }
