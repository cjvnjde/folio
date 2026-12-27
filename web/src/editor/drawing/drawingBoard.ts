import {
  ActiveSelection,
  Canvas,
  IText,
  PencilBrush,
  Point,
  util,
  type FabricObject,
  type TMat2D,
} from 'fabric'
import { whole, type Box, type Point as Position, type Size } from '../../ui/crop'
import {
  arrow,
  backdrop,
  box,
  colorOf,
  frame,
  highlighter,
  label,
  line,
  rgba,
  textStyle,
  type Picture,
} from './drawing'
import { isUnedited, unedited, type Edits, type Objects } from './drawingFile'
import { isShape, type Shape, type Style } from './drawingTools'
import { asIs, mirror, shownPart, tidy, turnedSize, turnRight, type Flip, type Layout } from './pictureLayout'

export interface BoardState {
  /** How many marks are selected. */
  selected: number
  /** The color of the selected marks, if they have the same one. */
  color?: string
  /** Whether anything differs from the original. */
  edited: boolean
  /** Whether anything differs from the picture as it was opened. */
  dirty: boolean
  layout: Layout
  canUndo: boolean
  canRedo: boolean
}
export const untouched: BoardState = {
  selected: 0,
  edited: false,
  dirty: false,
  layout: asIs,
  canUndo: false,
  canRedo: false,
}

const accentOf = (element: HTMLElement) =>
  getComputedStyle(element).getPropertyValue('--accent').trim() || '#2268bd'

const steps = Math.PI / 4
// Shift keeps lines and arrows at 45° steps and makes squares and circles.
function straighten(kind: Shape, start: Position, end: Position): Position {
  const dx = end.x - start.x,
    dy = end.y - start.y
  if (kind === 'line' || kind === 'arrow') {
    const angle = Math.round(Math.atan2(dy, dx) / steps) * steps
    const length = Math.hypot(dx, dy)
    return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length }
  }
  const side = Math.max(Math.abs(dx), Math.abs(dy))
  return { x: start.x + Math.sign(dx || 1) * side, y: start.y + Math.sign(dy || 1) * side }
}

function shape(kind: Shape, from: Position, to: Position, color: string, width: number) {
  const object =
    kind === 'line'
      ? line(from, to, color, width)
      : kind === 'arrow'
        ? arrow(from, to, color, width)
        : box(kind, from, to, color, width)
  object.set({ selectable: false, evented: false })
  return object
}

/**
 * The picture with the marks on it, how it is cropped and turned, and the undo history of
 * both. Marks use pixels of the turned picture; the zoom fits what is shown to the page.
 */
export class DrawingBoard {
  private canvas: Canvas
  // Snapshots of all edits as JSON. The first is the picture as opened.
  private stack: string[] = []
  private index = 0
  private layout: Layout
  private restoring = false
  private disposed = false
  /** Done once the marks are on the picture. */
  readonly ready: Promise<void>
  // The shape that follows the pointer.
  private draft?: { kind: Shape; start: Position; end: Position; object: FabricObject }
  // Where a text begins once the pointer is up.
  private begun?: Position
  // Set during a click that only ends the typing. It does not start another text.
  private finishing = false

  constructor(
    host: HTMLElement,
    private editor: HTMLElement,
    private picture: Picture,
    private style: Style,
    private changed: (state: BoardState) => void,
  ) {
    const element = document.createElement('canvas')
    host.append(element)
    const canvas = new Canvas(element, {
      preserveObjectStacking: true,
      uniformScaling: false,
      stopContextMenu: true,
    })
    this.canvas = canvas
    canvas.selectionColor = rgba('#7aa7e0', 0.15)
    canvas.selectionBorderColor = accentOf(editor)
    this.layout = picture.edits.layout
    canvas.backgroundImage = backdrop(picture, this.layout)
    canvas.freeDrawingBrush = new PencilBrush(canvas)
    this.ready = this.load(picture.edits)
    canvas.on('mouse:down:before', () => (this.finishing = this.typing !== undefined))
    canvas.on('mouse:down', ({ scenePoint, target }) => this.press(this.clamp(scenePoint), target))
    canvas.on('mouse:move', ({ scenePoint, e }) => this.drag(this.clamp(scenePoint), e.shiftKey))
    canvas.on('mouse:up', ({ target }) => this.release(target))
    canvas.on('path:created', ({ path }) => {
      if (this.style.mode === 'marker') path.set({ stroke: this.style.color, opacity: highlighter.opacity })
      this.prepare(path)
      this.record()
    })
    canvas.on('object:modified', () => this.record())
    // The caret can have left what is in view.
    canvas.on('text:changed', () => this.report())
    canvas.on('text:selection:changed', () => this.report())
    canvas.on('text:editing:exited', ({ target }) => {
      if (this.restoring) return
      if (!target.text.trim()) canvas.remove(target)
      this.record()
      requestAnimationFrame(() => this.refocus())
    })
    for (const type of ['selection:created', 'selection:updated', 'selection:cleared'] as const)
      canvas.on(type, () => {
        const active = canvas.getActiveObject()
        if (active instanceof ActiveSelection) this.decorate(active)
        this.report()
      })
  }

  destroy() {
    this.disposed = true
    const { canvas } = this
    const element = canvas.getElement()
    void canvas.dispose().then(() => element.remove())
  }

  /** Changes what the pointer does from now on. */
  use(style: Style) {
    const { canvas } = this
    const { mode, color, width } = style
    this.style = style
    canvas.isDrawingMode = mode === 'pen' || mode === 'marker'
    canvas.selection = mode === 'select'
    canvas.defaultCursor = mode === 'select' ? 'default' : mode === 'text' ? 'text' : 'crosshair'
    canvas.getObjects().forEach((object) => this.interactive(object))
    if (mode !== 'select' && mode !== 'text' && mode !== 'zoom') canvas.discardActiveObject()
    canvas.requestRenderAll()
    const brush = canvas.freeDrawingBrush!
    brush.color = mode === 'marker' ? rgba(color, highlighter.opacity) : color
    brush.width = mode === 'marker' ? width * highlighter.widen : width
  }

  /** The size of the whole picture, turned as it is now. */
  get area(): Size {
    return turnedSize(this.picture.size, this.layout)
  }
  /** All that there is to see: the whole picture while it is cropped, and else what is kept. */
  get shown(): Box {
    return this.style.mode === 'crop' ? whole(this.area) : shownPart(this.picture.size, this.layout)
  }
  /** Shows a part of the picture, with so many pixels of the page for each one of it. */
  look({ x, y, width, height }: Box, scale: number) {
    const { canvas } = this
    const size = { width: Math.round(width * scale), height: Math.round(height * scale) }
    const place: TMat2D = [scale, 0, 0, scale, -x * scale, -y * scale]
    const fits = size.width === canvas.width && size.height === canvas.height
    if (fits && place.every((value, index) => value === canvas.viewportTransform[index])) return
    if (!fits) canvas.setDimensions(size)
    canvas.setViewportTransform(place)
    // A canvas is empty after it got another size, which nobody should see.
    if (fits) canvas.requestRenderAll()
    else canvas.renderAll()
  }

  /** Keeps another part of the picture, or saves it in another width. */
  crop(change: Pick<Layout, 'crop' | 'width'>) {
    this.endText()
    this.layout = tidy(this.picture.size, { ...this.layout, ...change })
    this.record()
  }
  turn = () => this.flip(turnRight(this.picture.size, this.layout))
  mirror = () => this.flip(mirror(this.picture.size, this.layout))
  // The marks go along with the picture. Only words are never mirrored.
  private flip({ layout, point, angle, mirrors }: Flip) {
    const { canvas } = this
    this.endText()
    canvas.discardActiveObject()
    for (const object of canvas.getObjects()) {
      const { x, y } = point(object.getCenterPoint())
      object.set({ angle: angle(object.angle) })
      if (mirrors && !(object instanceof IText)) object.set({ flipX: !object.flipX })
      object.setPositionByOrigin(new Point(x, y), 'center', 'center')
      object.setCoords()
    }
    this.arrange(layout)
    this.record()
  }
  private arrange(layout: Layout) {
    this.layout = layout
    this.canvas.backgroundImage = backdrop(this.picture, layout)
    this.canvas.requestRenderAll()
  }
  /** Takes back all that was ever done with the picture, as one step. */
  restore() {
    const { canvas } = this
    this.endText()
    canvas.discardActiveObject()
    canvas.remove(...canvas.getObjects())
    this.arrange(unedited.layout)
    this.record()
  }

  // The canvas, unlike each mark, writes marks inside a multiple selection
  // with their place on the picture rather than within the selection.
  private marks(): Objects {
    return this.canvas.toObject().objects
  }
  /** Ends what is going on and returns what to save. */
  finish(): Edits {
    this.endText()
    this.canvas.discardActiveObject()
    this.canvas.requestRenderAll()
    return this.edits()
  }
  private edits(): Edits {
    return { objects: this.marks(), layout: this.layout }
  }

  private get typing() {
    const active = this.canvas.getActiveObject()
    return active instanceof IText && active.isEditing ? active : undefined
  }
  /** Where someone types in the picture. */
  get caret(): Box | undefined {
    const { typing } = this
    if (!typing) return
    const at = typing.selectionStart
    const { left, top, height } = typing.getCursorRenderingData(at, typing._getCursorBoundaries(at, true))
    const ends = [new Point(left, top), new Point(left, top + height)]
    const [a, b] = ends.map((end) => end.transform(typing.calcTransformMatrix()))
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    }
  }
  /** Ends the typing in a text, and tells whether there was any. */
  endText() {
    const { typing } = this
    typing?.exitEditing()
    return !!typing
  }
  /** Goes on with the text that is being typed, and tells whether there is one. */
  goOn() {
    const { typing } = this
    typing?.hiddenTextarea?.focus({ preventScroll: true })
    return !!typing
  }
  /** Ends the typing or the selection, and tells whether there was any. */
  deselect() {
    if (this.endText()) return true
    if (!this.canvas.getActiveObject()) return false
    this.canvas.discardActiveObject()
    this.canvas.requestRenderAll()
    return true
  }

  undo = () => this.travel(-1)
  redo = () => this.travel(1)
  private async travel(step: number) {
    const { canvas } = this
    // A text that is being typed becomes a step of its own first.
    this.endText()
    const target = this.index + step
    if (this.restoring || target < 0 || target >= this.stack.length) return
    this.restoring = true
    try {
      canvas.discardActiveObject()
      const { objects, layout }: Edits = JSON.parse(this.stack[target])
      const marks = await util.enlivenObjects<FabricObject>(objects)
      if (this.disposed) return
      canvas.remove(...canvas.getObjects())
      this.add(marks)
      this.arrange(layout)
      this.index = target
    } finally {
      this.restoring = false
      this.report()
    }
  }

  /** The colors of the marks, the newest first. */
  get colors() {
    return this.canvas
      .getObjects()
      .toReversed()
      .flatMap((object) => colorOf(object) ?? [])
  }
  /** What is on the screen, with everything that was drawn. */
  readonly painted = () => {
    this.canvas.renderAll()
    return this.canvas.getElement()
  }

  /** Restyles the selected marks. While someone still tries colors, that is no step to undo yet. */
  restyle(change: { color?: string; width?: number }, trying = false) {
    const objects = this.canvas.getActiveObjects()
    if (!objects.length) return
    for (const object of objects) {
      if (object instanceof IText) {
        const style = textStyle(change.color ?? (object.fill as string), change.width ?? object.fontSize / 5)
        object.set(
          change.color
            ? { fill: style.fill, stroke: style.stroke }
            : { fontSize: style.fontSize, strokeWidth: style.strokeWidth },
        )
      } else {
        if (change.color) {
          object.set({ stroke: change.color })
          if (object.fill && object.fill !== 'transparent') object.set({ fill: change.color })
        }
        if (change.width)
          object.set({ strokeWidth: object.opacity < 1 ? change.width * highlighter.widen : change.width })
      }
      object.setCoords()
    }
    this.canvas.requestRenderAll()
    if (!trying) this.record()
  }

  /** Removes the selected marks. */
  remove() {
    const { canvas } = this
    if (this.typing) return
    const objects = canvas.getActiveObjects()
    if (!objects.length) return
    canvas.discardActiveObject()
    canvas.remove(...objects)
    canvas.requestRenderAll()
    this.record()
  }

  private async load({ objects }: Edits) {
    const marks = await util.enlivenObjects<FabricObject>(objects).catch(() => [])
    if (this.disposed) return
    this.add(marks)
    this.stack = [this.snapshot()]
    this.report()
  }
  private add(objects: FabricObject[]) {
    for (const object of objects) this.prepare(object)
    this.canvas.add(...objects)
    this.canvas.requestRenderAll()
  }
  private snapshot() {
    return JSON.stringify(this.edits())
  }
  /** Makes what changed a step to undo, if anything did. */
  record() {
    if (this.restoring) return
    const next = this.snapshot()
    if (next === this.stack[this.index]) return
    this.stack = [...this.stack.slice(0, this.index + 1), next]
    this.index = this.stack.length - 1
    this.report()
  }
  private report() {
    const { stack, index } = this
    if (this.disposed) return
    const selected = this.canvas.getActiveObjects()
    const [color, ...others] = new Set(selected.map(colorOf))
    this.changed({
      selected: selected.length,
      ...(color && !others.length && { color }),
      edited: !isUnedited(this.edits()),
      dirty: stack.length > 0 && stack[index] !== stack[0],
      layout: this.layout,
      canUndo: index > 0,
      canRedo: index < stack.length - 1,
    })
  }

  private prepare(object: FabricObject) {
    this.decorate(object)
    if (object instanceof IText) object.hiddenTextareaContainer = this.editor
    else object.set({ strokeUniform: true })
    this.interactive(object)
  }
  // Only the current tool's marks react to the pointer.
  private interactive(object: FabricObject) {
    const { mode } = this.style
    const on = mode === 'select' || (mode === 'text' && object instanceof IText)
    object.set({ selectable: on, evented: on })
  }
  // Selection frames and handles in the app's accent color.
  private decorate(object: FabricObject) {
    const accent = accentOf(this.editor)
    object.set({
      borderColor: accent,
      cornerColor: accent,
      cornerStrokeColor: '#ffffff',
      cornerStyle: 'circle',
      transparentCorners: false,
      padding: 4,
    })
  }
  // Keeps shortcuts working once a text box or a clicked control goes away.
  private refocus() {
    const active = document.activeElement
    if (!active || active === document.body || !this.editor.contains(active))
      this.editor.focus({ preventScroll: true })
  }

  private clamp({ x, y }: Position): Position {
    const part = this.shown
    return {
      x: Math.max(part.x, Math.min(part.x + part.width, x)),
      y: Math.max(part.y, Math.min(part.y + part.height, y)),
    }
  }
  private press(at: Position, target?: FabricObject) {
    const { canvas, finishing } = this
    const { mode, color, width } = this.style
    if (mode === 'text') {
      if (!(target instanceof IText) && !finishing) this.begun = at
    } else if (isShape(mode)) {
      this.draft = { kind: mode, start: at, end: at, object: shape(mode, at, at, color, width) }
      canvas.add(this.draft.object)
    }
  }
  private drag(at: Position, straight: boolean) {
    const { canvas, draft } = this
    if (!draft) return
    const { kind, start } = draft
    const { color, width } = this.style
    const end = straight ? this.clamp(straighten(kind, start, at)) : at
    draft.end = end
    if (kind === 'line' || kind === 'arrow') {
      canvas.remove(draft.object)
      draft.object = shape(kind, start, end, color, width)
      canvas.add(draft.object)
    } else {
      draft.object.set(frame(kind, start, end))
      draft.object.setCoords()
    }
    canvas.requestRenderAll()
  }
  private release(target?: FabricObject) {
    const { canvas, draft, begun } = this
    this.begun = undefined
    if (begun) {
      const text = label('', begun, this.style.color, this.style.width)
      this.prepare(text)
      canvas.add(text)
      canvas.setActiveObject(text)
      text.enterEditing()
    } else if (
      this.style.mode === 'text' &&
      target instanceof IText &&
      !target.isEditing &&
      !this.finishing
    ) {
      target.enterEditing()
      target.selectAll()
    }
    if (!draft) return
    this.draft = undefined
    const { object, start, end } = draft
    if (Math.hypot(end.x - start.x, end.y - start.y) * canvas.getZoom() < 4) {
      canvas.remove(object)
      return
    }
    this.prepare(object)
    this.record()
  }

  /** Gives up what the pointer has begun, such as a line or a move, because it is not meant. */
  stop() {
    const { canvas, draft } = this
    this.begun = undefined
    this.draft = undefined
    this.finishing = true
    if (draft) canvas.remove(draft.object)
    // Fabric.js has no way to end these without keeping them.
    const inside = canvas as unknown as { _isCurrentlyDrawing: boolean; _groupSelector: unknown }
    inside._isCurrentlyDrawing = false
    inside._groupSelector = null
    canvas.freeDrawingBrush = new PencilBrush(canvas)
    this.use(this.style)
    const move = canvas._currentTransform
    canvas._currentTransform = null
    if (move) {
      // The origin is the one of the move, not of the mark.
      const { originX: _x, originY: _y, ...before } = move.original
      move.target.set(before)
      move.target.setCoords()
    }
    canvas.clearContext(canvas.contextTop)
    canvas.requestRenderAll()
  }
}
