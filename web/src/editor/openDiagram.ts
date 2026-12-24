import type { EditorView } from '@codemirror/view'
import { LoadError } from '../lib/lazyPart'
import { drawingIn } from './diagram'
import { isFlowchart } from './diagramKind'
import type { Point } from './flowPicture'
import type { Span } from './gallery'
import { editView, leaveView } from './openView'
import { openView } from './presentation'
import type { PreviewSizes } from './resize'
import { TypedAhead } from './typedAhead'
import type { EditorProps } from './types'

// A flowchart or a sequence diagram in the note opens for editing in its place, on a canvas
// where its parts can move (see canvasEditor.ts). This opens it, and gives the canvas its
// place in the note.

/** What the note does with an open diagram, whatever kind it is. */
interface Canvas {
  readonly isDrawn: boolean
  receive: (slot: Slot) => void
  begin: (next: Opening) => void
  freeze: () => void
  destroy: () => void
}
/** Edits one kind of diagram. */
interface Part {
  Editor: new (view: EditorView, slot: Slot, opening: Opening) => Canvas
  /** Draws a diagram that will probably be opened. */
  prepare: (source: string, dark: boolean) => Promise<{ picture: unknown }>
  /** Whether there is surely nothing to move at a point of a closed diagram. */
  isBeside: (source: string, dark: boolean, at: Point) => boolean
}

// The canvas is only needed by those who edit diagrams.
const loaders = {
  flowchart: (): Promise<Part> => import('./diagramEditor'),
  sequence: (): Promise<Part> => import('./sequenceEditor'),
}
const loaded: Partial<Record<keyof typeof loaders, Part>> = {}
const kindOf = (source: string) => (isFlowchart(source) ? 'flowchart' : 'sequence')
async function load(source: string) {
  const kind = kindOf(source)
  try {
    return (loaded[kind] ??= await loaders[kind]())
  } catch (error) {
    throw new LoadError(error)
  }
}

/** The mouse, from the moment its button went down on a closed diagram. */
export interface Press {
  readonly from: Point
  at: Point
  held: boolean
}

/** What to do with a diagram once it is open. */
export interface Opening {
  /** Where it was clicked, as a part of the picture's width and height. */
  at?: Point
  /** Whether to edit the text there. */
  typing?: boolean
  /** Moves what is there at once, for as long as the button is held. */
  press?: Press
  /** Whether it was just put into the note. */
  isNew?: boolean
  /** Has what is typed until it is open, for its first text. */
  ahead?: TypedAhead
  /** Whether it covers the page. */
  big?: boolean
}
let opening: Opening = {}

/** Opens a diagram of the note for editing. */
export function editDiagram(view: EditorView, span: Span, next: Opening = {}) {
  if (view.state.facet(openView)?.from === span.from) editors.get(view)?.resume(next)
  opening = next
  editView(view, span)
  opening = {}
  if (next.isNew) editors.get(view)?.expectText()
}

/** Opens a diagram over the page, unless it can only be changed in its code. */
export async function expandDiagram(view: EditorView, span: () => Span, source: string, dark: boolean) {
  try {
    const { prepare } = await load(source)
    if (!(await prepare(source, dark)).picture) return false
  } catch {
    // It can still grow in its place.
    return false
  }
  editDiagram(view, span(), { big: true })
  return true
}

/** Where a diagram is drawn, and what it is. */
export interface Slot {
  host: HTMLElement
  body: HTMLElement
  source: string
  props: EditorProps
  sizes: PreviewSizes
}

/** Edits the open diagram of a note, also while its element in the note changes. */
class OpenDiagram {
  private editor?: Canvas
  private closed = false

  constructor(
    private readonly view: EditorView,
    private slot: Slot,
    private next: Opening,
  ) {
    void this.open()
  }

  private async open() {
    try {
      // CodeMirror puts the element on the page before this continues.
      const { Editor } = await load(this.slot.source)
      if (!this.closed) this.editor = new Editor(this.view, this.slot, this.next)
    } catch (error) {
      if (this.closed) return
      this.slot.props.onError((error as Error).message)
      leaveView(this.view)
    }
  }

  /** Whether the canvas is drawn, and not the picture of the closed diagram. */
  get isDrawn() {
    return !!this.editor?.isDrawn
  }

  receive(slot: Slot) {
    this.slot = slot
    this.editor?.receive(slot)
  }

  resume(next: Opening) {
    if (this.editor) this.editor.begin(next)
    else this.next = { ahead: this.next.ahead, ...next }
  }

  /** Takes what is typed from now on for the first text of a new diagram. */
  expectText() {
    this.next = { ...this.next, ahead: new TypedAhead(this.view) }
  }

  /** Ends when another element shows the diagram, unless that was only moved. */
  release(host: HTMLElement) {
    queueMicrotask(() => {
      if (this.slot.host === host) this.close()
    })
  }

  /** Puts the picture back that the note shows. The canvas stays until it is there. */
  async leave(redraw: () => Promise<void>) {
    editors.delete(this.view)
    const { body } = this.slot
    const height = body.offsetHeight
    const drawn = this.isDrawn
    this.editor?.freeze()
    await redraw()
    if (drawn) glide(body, height)
    this.close()
  }

  private close() {
    this.closed = true
    this.next.ahead?.remove()
    if (editors.get(this.view) === this) editors.delete(this.view)
    this.editor?.destroy()
  }
}
const editors = new WeakMap<EditorView, OpenDiagram>()

// The page below follows when the picture is less high than the canvas was.
function glide(element: HTMLElement, before: number) {
  const after = element.offsetHeight
  if (before === after || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  element.animate(
    [before, after].map((height) => ({ height: height + 'px', overflow: 'clip' })),
    { duration: 180, easing: 'cubic-bezier(0.2, 0.75, 0.25, 1)' },
  )
}

/** Draws an open diagram in an element of the note, or what became of it there. */
export function showDiagram(view: EditorView, slot: Slot) {
  const open = editors.get(view)
  if (open) open.receive(slot)
  else editors.set(view, new OpenDiagram(view, slot, opening))
}
/** Whether the canvas has taken the place of the picture. */
export const isDrawn = (view: EditorView) => !!editors.get(view)?.isDrawn
export const leaveDiagram = (view: EditorView, redraw: () => Promise<void>) =>
  editors.get(view)?.leave(redraw) ?? redraw()
export const releaseDiagram = (view: EditorView, host: HTMLElement) => editors.get(view)?.release(host)

/** Opens a closed diagram with a click, or by moving something in it. */
export function opensCanvas(body: HTMLElement, open: (next: Opening) => void, source: string, dark: boolean) {
  const inside = (event: MouseEvent) => {
    const { target } = event
    if (event.button !== 0 || !(target instanceof Element)) return null
    if (target.closest('button, .folio-diagram')) return null
    const image = body.querySelector<HTMLImageElement>('.fr-diagram > img')
    const area = image && drawingIn(image)
    if (!area) return {}
    return {
      at: { x: (event.clientX - area.left) / area.width, y: (event.clientY - area.top) / area.height },
    }
  }
  const prepare = () =>
    void load(source).then(
      ({ prepare }) => prepare(source, dark),
      () => {},
    )
  let moved = false
  body.addEventListener('pointerenter', ({ pointerType }) => pointerType === 'touch' || prepare())
  body.addEventListener('pointerdown', (event) => {
    moved = false
    const next = event.isPrimary && inside(event)
    if (!next) return
    prepare()
    if (event.pointerType === 'touch' || !next.at || body.querySelector('.fr-expanded')) return
    const from = { x: event.clientX, y: event.clientY }
    const press: Press = { from, at: from, held: true }
    const following = new AbortController()
    const { signal } = following
    window.addEventListener(
      'pointermove',
      ({ clientX: x, clientY: y }) => {
        press.at = { x, y }
        if (moved || Math.hypot(x - from.x, y - from.y) <= 3) return
        if (loaded[kindOf(source)]?.isBeside(source, dark, next.at)) return following.abort()
        moved = true
        open({ ...next, press })
      },
      { signal },
    )
    const stop = () => {
      press.held = false
      following.abort()
    }
    for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, stop, { signal })
  })
  body.addEventListener('click', (event) => {
    const next = event.detail < 2 && !moved && inside(event)
    if (!next) return
    event.preventDefault()
    event.stopPropagation()
    open(next)
  })
  body.addEventListener('dblclick', (event) => {
    const next = inside(event)
    if (!next) return
    event.preventDefault()
    open({ ...next, typing: true })
  })
}
