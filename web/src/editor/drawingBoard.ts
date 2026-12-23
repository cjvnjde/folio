import { ActiveSelection, Canvas, FabricImage, IText, PencilBrush, util, type FabricObject } from 'fabric'
import {
  arrow,
  box,
  frame,
  highlighter,
  label,
  line,
  rgba,
  textStyle,
  type Objects,
  type Picture,
  type Position,
} from './drawing'
import { isShape, type Shape, type Style } from './drawingTools'

export interface BoardState {
  /** How many marks are selected. */
  selected: number
  /** Whether there are marks at all. */
  drawn: boolean
  /** Whether anything differs from the drawing as it was opened. */
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
}
export const untouched: BoardState = {
  selected: 0,
  drawn: false,
  dirty: false,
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
 * The picture with the marks on it, and their undo history. Marks use image
 * pixels; the zoom fits them to the page.
 */
export class DrawingBoard {
  private canvas: Canvas
  // Snapshots of every mark as JSON. The first is the drawing as opened.
  private stack: string[] = []
  private index = 0
  private restoring = false
  private disposed = false
  // The shape that follows the pointer.
  private draft?: { kind: Shape; start: Position; end: Position; object: FabricObject }
  // Set during a click that only ends the typing. It does not start another text.
  private finishing = false

  constructor(
    host: HTMLElement,
    private dialog: HTMLElement,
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
    canvas.selectionBorderColor = accentOf(dialog)
    canvas.backgroundImage = new FabricImage(picture.image, {
      originX: 'left',
      originY: 'top',
      left: 0,
      top: 0,
      excludeFromExport: true,
    })
    canvas.freeDrawingBrush = new PencilBrush(canvas)
    void this.load(picture.objects)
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
    if (mode !== 'select' && mode !== 'text') canvas.discardActiveObject()
    canvas.requestRenderAll()
    const brush = canvas.freeDrawingBrush!
    brush.color = mode === 'marker' ? rgba(color, highlighter.opacity) : color
    brush.width = mode === 'marker' ? width * highlighter.widen : width
  }

  resize(scale: number) {
    const { canvas } = this
    const { naturalWidth, naturalHeight } = this.picture.image
    canvas.setDimensions({
      width: Math.round(naturalWidth * scale),
      height: Math.round(naturalHeight * scale),
    })
    canvas.setZoom(scale)
    canvas.requestRenderAll()
  }

  // The canvas, unlike each mark, writes marks inside a multiple selection
  // with their place on the picture rather than within the selection.
  private marks(): Objects {
    return this.canvas.toObject().objects
  }
  /** Ends what is going on and returns the marks to save. */
  finish() {
    this.endText()
    this.canvas.discardActiveObject()
    return this.marks()
  }

  private get typing() {
    const active = this.canvas.getActiveObject()
    return active instanceof IText && active.isEditing ? active : undefined
  }
  /** Ends the typing in a text, and tells whether there was any. */
  endText() {
    const { typing } = this
    typing?.exitEditing()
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
      const objects = await util.enlivenObjects<FabricObject>(JSON.parse(this.stack[target]))
      canvas.remove(...canvas.getObjects())
      this.add(objects)
      this.index = target
    } finally {
      this.restoring = false
      this.report()
    }
  }

  /** Restyles the selected marks. */
  restyle(change: { color?: string; width?: number }) {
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
    this.record()
  }

  /** Removes the selected marks, or all of them if none is selected. */
  remove(orAll = false) {
    const { canvas } = this
    if (this.typing) return
    const selected = canvas.getActiveObjects()
    const objects = selected.length || !orAll ? selected : canvas.getObjects()
    if (!objects.length) return
    canvas.discardActiveObject()
    canvas.remove(...objects)
    canvas.requestRenderAll()
    this.record()
  }

  private async load(marks: Objects) {
    const objects = await util.enlivenObjects<FabricObject>(marks).catch(() => [])
    if (this.disposed) return
    this.add(objects)
    this.stack = [this.snapshot()]
    this.report()
  }
  private add(objects: FabricObject[]) {
    for (const object of objects) this.prepare(object)
    this.canvas.add(...objects)
    this.canvas.requestRenderAll()
  }
  private snapshot() {
    return JSON.stringify(this.marks())
  }
  private record() {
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
    this.changed({
      selected: this.canvas.getActiveObjects().length,
      drawn: (stack[index] ?? '[]') !== '[]',
      dirty: stack.length > 0 && stack[index] !== stack[0],
      canUndo: index > 0,
      canRedo: index < stack.length - 1,
    })
  }

  private prepare(object: FabricObject) {
    this.decorate(object)
    if (object instanceof IText) object.hiddenTextareaContainer = this.dialog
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
    const accent = accentOf(this.dialog)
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
    if (!active || active === document.body || !this.dialog.contains(active))
      this.dialog.focus({ preventScroll: true })
  }

  private clamp({ x, y }: Position): Position {
    const { naturalWidth, naturalHeight } = this.picture.image
    return { x: Math.max(0, Math.min(naturalWidth, x)), y: Math.max(0, Math.min(naturalHeight, y)) }
  }
  private press(at: Position, target?: FabricObject) {
    const { canvas, finishing } = this
    const { mode, color, width } = this.style
    if (mode === 'text') {
      if (target instanceof IText || finishing) return
      const text = label('', at, color, width)
      this.prepare(text)
      canvas.add(text)
      canvas.setActiveObject(text)
      text.enterEditing()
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
    const { canvas, draft } = this
    if (this.style.mode === 'text' && target instanceof IText && !target.isEditing && !this.finishing) {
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
}
