import { isolateHistory } from '@codemirror/commands'
import { EditorView, repositionTooltips } from '@codemirror/view'
import type { ReactNode } from 'react'
import { leaveText } from '../../ui/takeFocus'
import { canvasMenus } from '../render/blockMenu'
import { changesBetween } from '../text/buffer'
import { drawingIn } from './diagram'
import { EDGE, type Point, type Rect } from './flowPicture'
import type { Opening, Slot } from './openDiagram'
import { blockAt, leaveView, revert, showEditorTools, toggleMarkdown } from '../render/openView'
import { openView } from '../text/presentation'
import { comeFrom, leaving } from '../parts/flight'
import { render, renderNow, unmount } from '../parts/reactWidget'
import { appBars, atTop, glideTools, placeAtTop, placeBelow, TOOLS_GAP } from '../parts/toolbar'
import { TypedAhead } from './typedAhead'
import './diagram.css'

export interface CanvasState {
  /** Why nothing can be changed on the canvas, such as a mistake in the code. */
  message: string
  /** Whether it covers the page. */
  big: boolean
  /** Whether its Markdown shows above it. */
  markdown: boolean
  /** The text that is being typed. It joins the change before when that made its part. */
  typing: { joins?: boolean } | null
}

/** Said when a change would do more to the code than it should. */
export const byHand = 'That can only be changed in the code of the diagram.'

/** A point of a picture, given as a part of its width and height. */
export const pointIn = ({ x, y, width, height }: Rect, at: Point) => ({
  x: x + at.x * width,
  y: y + at.y * height,
})

/**
 * A diagram that is open for editing: its place in the note and over the page, its toolbar
 * and menu, and how a change of its code gets into the note, as one step to undo. What is on
 * the canvas depends on the kind of the diagram.
 */
export abstract class CanvasEditor<State extends CanvasState> {
  /** The canvas. It keeps its element when the block gets another one in the note. */
  readonly element = document.createElement('div')
  /** Whether the canvas is in the note, in place of the picture. */
  isDrawn = false
  /** Where the canvas starts: with everything at its place in the picture. */
  start = { x: EDGE, y: EDGE, zoom: 1, height: 0, left: EDGE, top: EDGE }
  /** Ends typing in the text field that is open, and keeps its text. */
  finish: (() => void) | undefined
  /** Where the canvas shows the diagram on the screen. */
  shown: () => DOMRect | undefined = () => undefined
  /** Moves the diagram from its last place, once the canvas shows it in the new one. */
  fly: (() => void) | undefined
  protected state: State
  protected readonly closing = new AbortController()
  protected source: string
  protected dark: boolean
  protected waiting = 0
  /** The most that it zooms in, unless it covers the page. */
  private scale = 1
  private readonly listeners = new Set<() => void>()
  private queue: Promise<unknown> = Promise.resolve()
  /** How often the note got other code that wasn't made on the canvas, such as with an undo. */
  private foreign = 0
  /** How often that was when the change was asked for that is being made now. */
  private asked = 0
  /** Has what is typed until its field is there. */
  private ahead: TypedAhead | undefined

  constructor(
    protected readonly view: EditorView,
    protected slot: Slot,
    private opening: Opening,
    state: Omit<State, keyof CanvasState>,
  ) {
    this.source = slot.source
    this.dark = slot.props.dark
    this.ahead = opening.ahead
    this.state = {
      ...{ ...state, message: '', big: false, typing: null },
      markdown: this.hasMarkdown(),
    } as State
    const { element } = this
    element.className = 'folio-diagram is-coming'
    element.tabIndex = -1
    element.role = 'group'
    element.ariaLabel = 'Diagram'
    element.addEventListener('keydown', (event) => this.press(event))
    canvasMenus.set(element, (event) => ({
      items: this.menuAt(event),
      // A menu would give the focus to the first thing in the canvas, which picks that.
      focus: () => {
        if (this.ahead) this.ahead.focus()
        else (element.querySelector('textarea') ?? element).focus({ preventScroll: true })
      },
    }))
    // The keyboard of a phone takes a half of the page when it opens.
    const observer = new ResizeObserver(() =>
      element.querySelector('textarea')?.scrollIntoView({ block: 'nearest' }),
    )
    observer.observe(view.scrollDOM)
    // A short note fills the page, so it keeps its height when the canvas in it grows. Then
    // CodeMirror leaves the toolbar in its place.
    const resized = new ResizeObserver(() => repositionTooltips(view))
    resized.observe(element)
    this.closing.signal.addEventListener('abort', () => {
      observer.disconnect()
      resized.disconnect()
    })
    void this.enqueue(async () => {
      const canChange = await this.open()
      this.showTools()
      // What can't be changed here opens with its Markdown.
      if (!canChange && !this.hasMarkdown()) toggleMarkdown(view)
      else if (!canChange) view.focus()
    }).finally(() => this.element.parentElement || this.forget())
  }

  /** Draws the diagram for the first time. Tells whether it can be changed. */
  protected abstract open(): Promise<boolean>
  /** Draws what the note says now. */
  protected abstract refresh(): Promise<void>
  /** Goes on with what opened the diagram, or with another click on it. */
  protected abstract resume(next: Opening): void
  /** What the picture covers. */
  protected abstract readonly frame: Rect | undefined
  protected abstract tools(): ReactNode
  /** Picks what is under the pointer, and gives the right-click menu for it. */
  protected abstract menuAt(event: MouseEvent): ReactNode
  protected abstract press(event: KeyboardEvent): void

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  readonly getState = () => this.state
  protected set(change: Partial<State>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  /* Its place in the note */

  /** Shows what the note says now, or moves to another element that shows the block. */
  receive(slot: Slot) {
    const moved = slot.body !== this.slot.body
    this.slot = slot
    if (moved && this.element.parentElement && !this.state.big) this.put()
    const markdown = this.hasMarkdown()
    if (markdown !== this.state.markdown) this.set({ markdown } as Partial<State>)
    const { source, props } = slot
    if (source === this.source && props.dark === this.dark) return
    if (source !== this.source) this.foreign++
    this.source = source
    this.dark = props.dark
    // A change that wasn't made on the canvas can be of any size.
    void this.enqueue(() => this.refresh())
  }

  private hasMarkdown() {
    return !!this.view.state.facet(openView)?.markdown
  }

  /** How large the closed picture shows the diagram. */
  zoomFor(frame: Rect) {
    const { element, slot, state, scale } = this
    const width = state.big ? slot.body.clientWidth : element.offsetWidth - 2 * EDGE
    return Math.max(0.2, Math.min(scale, width / frame.width))
  }

  // A diagram that was resized keeps its scale, also when it gets another shape.
  protected keepScale() {
    const { view, slot, frame } = this
    const { sizes } = slot
    const { from, to } = view.state.facet(openView) ?? {}
    if (!frame || from === undefined || !sizes.get(from, 'mermaid')) return
    const zoom = this.zoomFor(frame)
    const [width, height] = [frame.width * zoom, frame.height * zoom].map(Math.round)
    sizes.set(from, to!, 'mermaid', { width, height })
    sizes.refresh()
  }

  // The canvas is drawn beside the picture first, and takes its place when it is ready.
  protected mount(content: ReactNode) {
    const { element, slot } = this
    const { body } = slot
    const frame = this.frame!
    const page = body.closest('.fr-widget')!.getBoundingClientRect()
    const image = body.querySelector<HTMLImageElement>('.fr-diagram:not(.fr-expanded) > img')
    const area = image && drawingIn(image)
    const zoom = area ? area.width / frame.width : Math.min(1, page.width / frame.width)
    // A picture with its own size can have some room around it.
    const left = area ? area.left - page.left : 0,
      top = area ? area.top - body.getBoundingClientRect().top : 0
    if (slot.sizes.get(this.view.state.facet(openView)?.from ?? -1, 'mermaid')) this.scale = zoom
    this.start = {
      x: EDGE + left - frame.x * zoom,
      y: EDGE + top - frame.y * zoom,
      zoom,
      height: 2 * top + (area?.height ?? frame.height * zoom) + 2 * EDGE,
      left: EDGE + left,
      top: EDGE + top,
    }
    element.style.width = page.width + 2 * EDGE + 'px'
    body.append(element)
    render(element, content)
  }

  /** The canvas has all that it shows, and takes the place of the picture. */
  protected arrive() {
    if (this.closing.signal.aborted || this.isDrawn) return
    this.isDrawn = true
    this.element.classList.remove('is-coming')
    this.element.style.width = ''
    this.put()
    this.set({})
    this.begin(this.opening)
  }

  private put() {
    this.slot.body.replaceChildren(this.element)
    repositionTooltips(this.view)
  }

  /** Goes on with what opened the diagram, once it is there. */
  begin(next: Opening) {
    if (this.isDrawn) {
      this.resume(next)
      this.rest()
      if (next.big) this.expand(true)
    } else this.opening = { ...this.opening, ...next }
  }

  /** Stops editing. The canvas stays until the picture takes its place. */
  freeze() {
    this.element.inert = true
    this.element.classList.add('is-leaving')
    // Its picture comes into the same place meanwhile.
    if (this.state.big) this.expand(false, this.slot.body)
    this.closing.abort()
    this.forget()
  }

  destroy() {
    this.closing.abort()
    this.forget()
    this.element.remove()
    unmount(this.element)
  }

  readonly focus = () => leaveText(this.element)
  readonly leave = () => {
    this.finish?.()
    leaveView(this.view)
  }
  readonly toggleMarkdown = () => {
    this.finish?.()
    toggleMarkdown(this.view)
  }

  /**
   * Covers the page with the canvas, or puts it back into the note. The place that it gets there
   * is empty until the diagram arrives.
   */
  readonly expand = (big = !this.state.big, place?: Element) => {
    const { element, view, slot } = this
    this.finish?.()
    const part = element.querySelector<HTMLElement>('.react-flow, .sequence-sheet')!
    const from = this.shown()
    const leave = big ? undefined : leaving(element, part)
    this.fly = () => {
      this.fly = undefined
      const to = this.shown()
      if (leave) leave(from, to, place ?? part.querySelector('.react-flow__viewport') ?? part)
      else if (to) comeFrom(element, part, from, to)
    }
    if (big) {
      const room = document.createElement('div')
      room.style.height = element.offsetHeight - 2 * EDGE + 'px'
      view.dom.append(element)
      slot.body.replaceChildren(room)
    } else this.put()
    element.classList.toggle('is-big', big)
    this.set({ big } as Partial<State>)
    glideTools(view)
    this.focus()
  }

  private showTools() {
    this.view.dispatch({
      effects: showEditorTools.of({
        pos: this.view.state.facet(openView)?.from ?? 0,
        above: false,
        strictSide: true,
        create: () => {
          const dom = document.createElement('div')
          dom.className = 'folio-edit-tools is-diagram'
          renderNow(dom, this.tools())
          return {
            dom,
            offset: { x: 0, y: TOOLS_GAP },
            // CodeMirror wouldn't make it small again after a shelf closes.
            resize: false,
            getCoords: () => this.place(dom),
            destroy: () => unmount(dom),
          }
        },
      }),
    })
  }

  /**
   * How much of the page is under the bars of the app and the toolbar of a canvas that covers it.
   * The toolbar can still be on its way there.
   */
  bars() {
    const { view } = this
    const { top, bottom } = appBars(view)
    const row = view.dom.querySelector<HTMLElement>('.folio-edit-tools .edit-row')
    if (!row) return { top, bottom }
    return { top: atTop(top) + TOOLS_GAP + row.offsetTop + row.offsetHeight, bottom }
  }

  /** Where the note starts to be in view, below the bar of the app. */
  protected get top() {
    const { view } = this
    return view.dom.getBoundingClientRect().top + appBars(view).top
  }
  // Over a canvas that covers the page, the toolbar is at the top.
  private place(tools: HTMLElement) {
    const { view, state, slot, element } = this
    // The canvas has its place and its size before it is drawn.
    const isThere = !!element.parentElement
    if (state.big || (isThere && !this.isDrawn && this.opening.big)) return placeAtTop(view, tools)
    return placeBelow(view, tools, (isThere ? element : slot.body).getBoundingClientRect())
  }

  /* Changes. They are made one after the other. */

  protected enqueue<Result>(job: () => Promise<Result>) {
    this.waiting++
    const { signal } = this.closing
    // A change is for what the canvas shows when it is asked for. Other code that the note
    // gets meanwhile is drawn after it.
    const asked = this.foreign
    const run = this.queue.then(async () => {
      signal.throwIfAborted()
      this.asked = asked
      return job()
    })
    this.queue = run
      .catch((error) => signal.aborted || this.slot.props.onError((error as Error).message))
      .finally(() => this.waiting--)
    return this.queue
  }

  /** Takes what is typed from now on for the text that a change opens at its end. */
  protected expectText<Result>(change: Promise<Result>) {
    const ahead = (this.ahead ??= new TypedAhead(this.view))
    ahead.waits++
    ahead.focus()
    return change.finally(() => {
      ahead.waits--
      this.rest()
    })
  }
  /** What was typed for the field that has just opened. */
  readonly takeTyped = () => {
    const { ahead, state } = this
    if (!ahead || !state.typing?.joins) return
    const typed = ahead.next()
    // What comes after it can be for another field.
    if (typed.end) queueMicrotask(() => this.rest())
    else this.forget()
    return typed
  }
  // No field takes more of it, unless it goes on with another part.
  private rest(): void {
    const { ahead } = this
    if (!ahead || ahead.waits || this.state.typing) return
    if (ahead.wantsNext()) {
      this.element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }))
      return this.rest()
    }
    const { hasFocus } = ahead
    this.forget()
    if (hasFocus) this.focus()
  }
  private forget() {
    this.ahead?.remove()
    this.ahead = undefined
  }

  /**
   * Puts other code into the note. A change that joins the one before is undone with it.
   * Nothing is written when the note got other code since the change was asked for: it was
   * made for what the canvas showed then, and would take back an undo or a sync.
   */
  protected write(text: string, joins = false) {
    const { view } = this
    const open = view.state.facet(openView)
    const block = open && blockAt(view.state.doc, open)
    if (!block || block.source !== this.source || this.asked !== this.foreign) return false
    if (text === block.source) return true
    this.source = text
    const changes: { from: number; to: number; insert: string }[] = []
    changesBetween(block.source, text).iterChanges((from, to, _from, _to, insert) =>
      changes.push({ from: block.from + from, to: block.from + to, insert: insert.toString() }),
    )
    view.dispatch({
      changes,
      // The rules for typing in the note are not for Mermaid.
      filter: false,
      userEvent: joins ? 'input.type.compose' : 'input',
      annotations: joins ? undefined : isolateHistory.of('full'),
    })
    return true
  }

  /**
   * Writes what was typed. It goes into the note at once, because a click somewhere else can
   * close the diagram, and is taken back if the job then finds that it isn't right.
   */
  protected writeFirst(
    before: string,
    text: string,
    joins: boolean | undefined,
    job: (early: boolean) => Promise<void>,
  ) {
    // Nothing is being drawn, so the canvas shows what the note says.
    if (!this.waiting) this.asked = this.foreign
    const early = !this.waiting && before === this.source && this.write(text, joins)
    return this.enqueue(async () => {
      try {
        await job(early)
      } catch (error) {
        if (early) this.write(before, true)
        throw error
      }
    })
  }

  readonly undo = (forward = false) => {
    this.finish?.()
    revert(this.view, forward)
  }
}
