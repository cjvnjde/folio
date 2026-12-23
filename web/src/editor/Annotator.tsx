import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Popover } from '@base-ui/react/popover'
import { ActiveSelection, Canvas, FabricImage, IText, PencilBrush, util, type FabricObject } from 'fabric'
import {
  ArrowUpRight,
  Circle,
  Eye,
  EyeOff,
  Highlighter,
  LoaderCircle,
  MousePointer2,
  Pencil,
  Redo2,
  Slash,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import { BackCloses } from '../ui/BackCloses'
import { closeOnBackdrop } from '../ui/backdrop'
import type { Entry } from '../api'
import { keys as shortcut } from '../ui/shortcuts'
import {
  arrow,
  box,
  colors,
  frame,
  highlighter,
  label,
  line,
  openPicture,
  renderPicture,
  rgba,
  sizes,
  textStyle,
  unitOf,
  type Objects,
  type Picture,
  type Position,
} from './drawing'
import './annotator.css'

type Shape = 'line' | 'arrow' | 'rect' | 'ellipse'
type Mode = 'select' | 'pen' | 'marker' | Shape | 'text'
interface Tool {
  mode: Mode
  label: string
  key: string
  icon: typeof Pencil
}

const select: Tool = { mode: 'select', label: 'Select and move', key: 'V', icon: MousePointer2 }
const pens: Tool[] = [
  { mode: 'pen', label: 'Pen', key: 'P', icon: Pencil },
  { mode: 'marker', label: 'Highlighter', key: 'H', icon: Highlighter },
]
const shapes: Tool[] = [
  { mode: 'line', label: 'Line', key: 'L', icon: Slash },
  { mode: 'arrow', label: 'Arrow', key: 'A', icon: ArrowUpRight },
  { mode: 'rect', label: 'Rectangle', key: 'R', icon: Square },
  { mode: 'ellipse', label: 'Ellipse', key: 'O', icon: Circle },
]
const text: Tool = { mode: 'text', label: 'Text', key: 'T', icon: Type }
const tools = [select, ...pens, ...shapes, text]
const isShape = (mode: Mode): mode is Shape => shapes.some((tool) => tool.mode === mode)

const accentOf = (element: HTMLElement) =>
  getComputedStyle(element).getPropertyValue('--accent').trim() || '#2268bd'

// A button of the island that opens its choices in a smaller island above it.
function Choices({
  name,
  open,
  setOpen,
  container,
  pressed,
  onPress,
  icon,
  children,
}: {
  name: string
  open: boolean
  setOpen: (open: boolean) => void
  container: RefObject<HTMLElement | null>
  pressed?: boolean
  onPress?: () => void
  icon: ReactNode
  children: ReactNode
}) {
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, { reason, event }) => {
        // The dialog itself closes the choices on a press outside of them.
        if (reason === 'outside-press') return
        // Escape closes only the choices, not the drawing.
        if (reason === 'escape-key') event.preventDefault()
        setOpen(next)
      }}
    >
      <Popover.Trigger
        className="icon"
        title={name}
        aria-label={name}
        aria-pressed={pressed}
        onClick={onPress}
      >
        {icon}
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner side="top" sideOffset={12} collisionPadding={10}>
          <Popover.Popup
            className="annotator-island annotator-choices"
            aria-label={name}
            initialFocus={false}
          >
            {children}
            <BackCloses />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function Annotator({
  entry,
  entries,
  assetURL,
  save,
  restore,
  close,
}: {
  entry: Entry
  entries: Entry[]
  assetURL: (id: string) => Promise<string>
  save: (file: File) => Promise<void>
  restore: (original: Entry) => void
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const board = useRef<Canvas | null>(null)
  const [loaded, setLoaded] = useState<Picture>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>('pen')
  // The pen and shape that their buttons show and choose.
  const [recent, setRecent] = useState({ pen: pens[0], shape: shapes[0] })
  const [panel, setPanel] = useState<'' | 'pen' | 'shape' | 'color' | 'size'>('')
  const [color, setColor] = useState(colors[0][0])
  const [size, setSize] = useState(1)
  const [selected, setSelected] = useState(0)
  const [original, setOriginal] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [scale, setScale] = useState(0)
  // Snapshots of every mark as JSON; the first is the drawing as opened.
  const history = useRef({ stack: [] as string[], index: 0, restoring: false })
  const [, setRevision] = useState(0)
  const unit = loaded ? unitOf(loaded.image) : 1
  const width = sizes[size][1] * unit
  const settings = useRef({ mode, color, width })
  settings.current = { mode, color, width }
  const { stack, index } = history.current
  const dirty = stack.length > 0 && stack[index] !== stack[0]
  const drawn = (stack[index] ?? '[]') !== '[]'

  const dismiss = useRef(() => {})
  // Set when a press outside only closed the open choices.
  const absorbed = useRef(false)
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    element.focus({ preventScroll: true })
    const release = closeOnBackdrop(element, () => dismiss.current())
    return () => {
      release()
      element.close()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let url = ''
    openPicture(entry, entries, assetURL, controller.signal)
      .then((picture) => {
        url = picture.url
        if (controller.signal.aborted) URL.revokeObjectURL(url)
        else setLoaded(picture)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : 'The picture could not be loaded.')
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [])

  // Keep shortcuts working once a text box or a clicked control goes away.
  function refocus() {
    const active = document.activeElement
    if (!active || active === document.body || !dialog.current?.contains(active))
      dialog.current?.focus({ preventScroll: true })
  }
  // Only the current tool's marks react to the pointer.
  function interactive(object: FabricObject) {
    const { mode } = settings.current
    const on = mode === 'select' || (mode === 'text' && object instanceof IText)
    object.set({ selectable: on, evented: on })
  }
  // Selection frames and handles in the app's accent color.
  function decorate(object: FabricObject) {
    const accent = accentOf(dialog.current!)
    object.set({
      borderColor: accent,
      cornerColor: accent,
      cornerStrokeColor: '#ffffff',
      cornerStyle: 'circle',
      transparentCorners: false,
      padding: 4,
    })
  }
  function prepare(object: FabricObject) {
    decorate(object)
    if (object instanceof IText) object.hiddenTextareaContainer = dialog.current
    else object.set({ strokeUniform: true })
    interactive(object)
  }
  // The canvas, unlike each mark, writes marks inside a multiple selection
  // with their place on the picture rather than within the selection.
  function marks(canvas: Canvas): Objects {
    return canvas.toObject().objects
  }
  function snapshot(canvas: Canvas) {
    return JSON.stringify(marks(canvas))
  }
  function record() {
    const canvas = board.current
    const state = history.current
    if (!canvas || state.restoring) return
    const next = snapshot(canvas)
    if (next === state.stack[state.index]) return
    state.stack = [...state.stack.slice(0, state.index + 1), next]
    state.index = state.stack.length - 1
    setRevision((value) => value + 1)
  }
  async function travel(step: number) {
    const canvas = board.current
    const state = history.current
    const target = state.index + step
    if (!canvas || state.restoring || target < 0 || target >= state.stack.length) return
    state.restoring = true
    try {
      canvas.discardActiveObject()
      const objects = await util.enlivenObjects<FabricObject>(JSON.parse(state.stack[target]))
      canvas.remove(...canvas.getObjects())
      objects.forEach(prepare)
      canvas.add(...objects)
      canvas.requestRenderAll()
      state.index = target
    } finally {
      state.restoring = false
      setRevision((value) => value + 1)
    }
  }

  // One Fabric canvas per dialog. Marks use image pixels; zoom fits the stage.
  useLayoutEffect(() => {
    const parent = host.current
    if (!loaded || !parent) return
    const element = document.createElement('canvas')
    parent.append(element)
    const canvas = new Canvas(element, {
      preserveObjectStacking: true,
      uniformScaling: false,
      stopContextMenu: true,
    })
    board.current = canvas
    canvas.selectionColor = rgba('#7aa7e0', 0.15)
    canvas.selectionBorderColor = accentOf(dialog.current!)
    canvas.backgroundImage = new FabricImage(loaded.image, {
      originX: 'left',
      originY: 'top',
      left: 0,
      top: 0,
      excludeFromExport: true,
    })
    canvas.freeDrawingBrush = new PencilBrush(canvas)
    let alive = true
    void util
      .enlivenObjects<FabricObject>(loaded.objects)
      .catch(() => [] as FabricObject[])
      .then((objects) => {
        if (!alive) return
        objects.forEach(prepare)
        canvas.add(...objects)
        canvas.requestRenderAll()
        history.current = { stack: [snapshot(canvas)], index: 0, restoring: false }
        setRevision((value) => value + 1)
      })

    const { naturalWidth: w, naturalHeight: h } = loaded.image
    const clamp = (point: Position): Position => ({
      x: Math.max(0, Math.min(w, point.x)),
      y: Math.max(0, Math.min(h, point.y)),
    })
    let draft: { kind: Shape; start: Position; end: Position; object: FabricObject } | null = null
    const shape = (kind: Shape, from: Position, to: Position, color: string, width: number) =>
      kind === 'line'
        ? line(from, to, color, width)
        : kind === 'arrow'
          ? arrow(from, to, color, width)
          : box(kind, from, to, color, width)
    // A click that only ends text editing does not start another text.
    let finishing = false
    canvas.on('mouse:down:before', () => {
      const active = canvas.getActiveObject()
      finishing = active instanceof IText && active.isEditing
      setConfirming(false)
    })
    canvas.on('mouse:down', ({ scenePoint, target }) => {
      const { mode, color, width } = settings.current
      const at = clamp(scenePoint)
      if (mode === 'text') {
        if (target instanceof IText || finishing) return
        const text = label('', at, color, width)
        prepare(text)
        canvas.add(text)
        canvas.setActiveObject(text)
        text.enterEditing()
        return
      }
      if (!isShape(mode)) return
      const object = shape(mode, at, at, color, width)
      object.set({ selectable: false, evented: false })
      canvas.add(object)
      draft = { kind: mode, start: at, end: at, object }
    })
    canvas.on('mouse:move', ({ scenePoint, e }) => {
      if (!draft) return
      const { start } = draft
      let end = clamp(scenePoint)
      const dx = end.x - start.x,
        dy = end.y - start.y
      // Shift keeps lines and arrows at 45° steps and makes squares and circles.
      const straight = draft.kind === 'line' || draft.kind === 'arrow'
      if (e.shiftKey && straight) {
        const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
        const length = Math.hypot(dx, dy)
        end = clamp({ x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length })
      } else if (e.shiftKey) {
        const side = Math.max(Math.abs(dx), Math.abs(dy))
        end = clamp({ x: start.x + Math.sign(dx || 1) * side, y: start.y + Math.sign(dy || 1) * side })
      }
      draft.end = end
      const { color, width } = settings.current
      if (draft.kind === 'line' || draft.kind === 'arrow') {
        canvas.remove(draft.object)
        draft.object = shape(draft.kind, start, end, color, width)
        draft.object.set({ selectable: false, evented: false })
        canvas.add(draft.object)
      } else {
        draft.object.set(frame(draft.kind, start, end))
        draft.object.setCoords()
      }
      canvas.requestRenderAll()
    })
    canvas.on('mouse:up', ({ target }) => {
      if (settings.current.mode === 'text' && target instanceof IText && !target.isEditing && !finishing) {
        target.enterEditing()
        target.selectAll()
      }
      if (!draft) return
      const { object, start, end } = draft
      draft = null
      if (Math.hypot(end.x - start.x, end.y - start.y) * canvas.getZoom() < 4) {
        canvas.remove(object)
        return
      }
      prepare(object)
      record()
    })
    canvas.on('path:created', ({ path }) => {
      const { mode, color } = settings.current
      if (mode === 'marker') path.set({ stroke: color, opacity: highlighter.opacity })
      prepare(path)
      record()
    })
    canvas.on('object:modified', record)
    canvas.on('text:editing:exited', ({ target }) => {
      if (history.current.restoring) return
      if (!target.text.trim()) canvas.remove(target)
      record()
      requestAnimationFrame(refocus)
    })
    const count = () => {
      const active = canvas.getActiveObject()
      if (active instanceof ActiveSelection) decorate(active)
      setSelected(canvas.getActiveObjects().length)
    }
    canvas.on('selection:created', count)
    canvas.on('selection:updated', count)
    canvas.on('selection:cleared', count)
    return () => {
      alive = false
      board.current = null
      void canvas.dispose().then(() => element.remove())
    }
  }, [loaded])

  // Fit the picture in the stage. Small pictures may grow to twice their size.
  useLayoutEffect(() => {
    const element = stage.current
    if (!element || !loaded) return
    const { naturalWidth: w, naturalHeight: h } = loaded.image
    const fit = () => {
      // Layout size, not the on-screen box, which the opening animation scales.
      const { clientWidth: width, clientHeight: height } = element
      const next = Math.max(0, Math.min((width - 2) / w, (height - 2) / h, 2))
      setScale(next)
      const canvas = board.current
      if (!canvas || !next) return
      canvas.setDimensions({ width: Math.round(w * next), height: Math.round(h * next) })
      canvas.setZoom(next)
      canvas.requestRenderAll()
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [loaded])

  useEffect(() => {
    const canvas = board.current
    if (!canvas) return
    canvas.isDrawingMode = mode === 'pen' || mode === 'marker'
    canvas.selection = mode === 'select'
    canvas.defaultCursor = mode === 'select' ? 'default' : mode === 'text' ? 'text' : 'crosshair'
    canvas.getObjects().forEach(interactive)
    if (mode !== 'select' && mode !== 'text') canvas.discardActiveObject()
    canvas.requestRenderAll()
  }, [mode, loaded])

  useEffect(() => {
    const brush = board.current?.freeDrawingBrush
    if (!brush) return
    brush.color = mode === 'marker' ? rgba(color, highlighter.opacity) : color
    brush.width = mode === 'marker' ? width * highlighter.widen : width
  }, [mode, color, width, loaded])

  function choose(next: Mode) {
    const active = board.current?.getActiveObject()
    if (active instanceof IText && active.isEditing) active.exitEditing()
    setMode(next)
    const pen = pens.find((tool) => tool.mode === next)
    const shape = shapes.find((tool) => tool.mode === next)
    if (pen) setRecent((value) => ({ ...value, pen }))
    if (shape) setRecent((value) => ({ ...value, shape }))
  }
  // Restyle the selected marks, and use the style for the next ones.
  function restyle(change: { color?: string; width?: number }) {
    const canvas = board.current
    const objects = canvas?.getActiveObjects() ?? []
    if (!canvas || !objects.length) return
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
    canvas.requestRenderAll()
    record()
  }
  function remove(all = false) {
    const canvas = board.current
    const active = canvas?.getActiveObject()
    if (!canvas || (active instanceof IText && active.isEditing)) return
    const objects = active ? canvas.getActiveObjects() : all ? canvas.getObjects() : []
    if (!objects.length) return
    canvas.discardActiveObject()
    canvas.remove(...objects)
    canvas.requestRenderAll()
    record()
  }

  function keys(event: React.KeyboardEvent) {
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && key === 'z') void travel(event.shiftKey ? 1 : -1)
    else if (mod && key === 'y') void travel(1)
    else if (event.key === 'Backspace' || event.key === 'Delete') remove()
    else if (!mod && !event.altKey && tools.some((tool) => tool.key.toLowerCase() === key)) {
      choose(tools.find((tool) => tool.key.toLowerCase() === key)!.mode)
      setPanel('')
    } else return
    event.preventDefault()
  }

  function requestClose() {
    if (busy) return
    if (dirty && !confirming) setConfirming(true)
    else close()
  }
  // The picture is surrounded by backdrop, so a press there can also just end
  // what is open. A second one never throws a drawing away.
  dismiss.current = () => {
    const active = board.current?.getActiveObject()
    if (absorbed.current) return
    if (active instanceof IText && active.isEditing) active.exitEditing()
    else if (confirming) setConfirming(false)
    else requestClose()
  }

  async function finish() {
    const canvas = board.current
    if (!loaded || !canvas || busy) return
    const active = canvas.getActiveObject()
    if (active instanceof IText && active.isEditing) active.exitEditing()
    canvas.discardActiveObject()
    const objects = marks(canvas)
    if (!objects.length) {
      if (loaded.annotated) restore(loaded.base)
      else close()
      return
    }
    setBusy(true)
    setError('')
    try {
      await save(await renderPicture(loaded, objects))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The drawing could not be saved.')
      setBusy(false)
    }
  }

  const note = loaded
    ? error ||
      (loaded.lost && !dirty
        ? 'The original of this drawing is no longer in the vault. New marks go on top of the saved picture.'
        : '')
    : error
  const button = ({ mode: value, label, key, icon: Icon }: Tool) => (
    <button
      key={value}
      className="icon"
      title={`${label} (${key})`}
      aria-label={label}
      aria-pressed={mode === value}
      onClick={() => {
        choose(value)
        setPanel('')
      }}
    >
      <Icon />
    </button>
  )
  const choices = (name: Exclude<typeof panel, ''>) => ({
    open: panel === name,
    setOpen: (open: boolean) => setPanel(open ? name : ''),
    container: dialog,
  })
  const Pen = recent.pen.icon
  const ShapeIcon = recent.shape.icon
  const bar = (index: number) => <span className="annotator-line" style={{ height: 2 + index * 2 }} />
  return (
    <dialog
      ref={dialog}
      className="annotator"
      tabIndex={-1}
      aria-label="Draw on image"
      onPointerDownCapture={(event) => {
        const inside = (event.target as Element).closest('.annotator-choices, [data-popup-open]')
        absorbed.current = !!panel && !inside
        if (absorbed.current) setPanel('')
      }}
      onCancel={(event) => {
        event.preventDefault()
        const canvas = board.current
        const active = canvas?.getActiveObject()
        if (active instanceof IText && active.isEditing) active.exitEditing()
        else if (canvas && active) {
          canvas.discardActiveObject()
          canvas.requestRenderAll()
        } else requestClose()
      }}
      onKeyDown={keys}
      // The browser may still close the dialog on a repeated Escape.
      onClose={close}
    >
      <div className="annotator-stage" ref={stage}>
        {loaded ? (
          <div
            className="annotator-canvas"
            style={{ width: loaded.image.naturalWidth * scale, height: loaded.image.naturalHeight * scale }}
          >
            <div ref={host} />
            {/* Covers the canvas, so nothing can be drawn while comparing. */}
            <img src={loaded.url} alt="Original picture" hidden={!original} draggable={false} />
          </div>
        ) : (
          !error && <LoaderCircle className="animate-spin" aria-label="Loading picture" />
        )}
      </div>
      <div className="annotator-dock">
        {note && (
          <p className="annotator-note" role={error ? 'alert' : 'status'}>
            {note}
          </p>
        )}
        <div className="annotator-island" role="toolbar" aria-label="Drawing tools" inert={confirming}>
          {button(select)}
          <Choices
            {...choices('pen')}
            name={`${recent.pen.label} (${recent.pen.key})`}
            pressed={mode === recent.pen.mode}
            onPress={() => choose(recent.pen.mode)}
            icon={<Pen />}
          >
            {pens.map(button)}
          </Choices>
          <Choices
            {...choices('shape')}
            name={`${recent.shape.label} (${recent.shape.key})`}
            pressed={mode === recent.shape.mode}
            onPress={() => choose(recent.shape.mode)}
            icon={<ShapeIcon />}
          >
            {shapes.map(button)}
          </Choices>
          {button(text)}
          <Choices
            {...choices('color')}
            name="Color"
            icon={<span className="annotator-swatch" style={{ background: color }} />}
          >
            {colors.map(([value, name]) => (
              <button
                key={value}
                className="icon"
                title={name}
                aria-label={name}
                aria-pressed={color === value}
                onClick={() => {
                  setColor(value)
                  restyle({ color: value })
                  setPanel('')
                }}
              >
                <span className="annotator-swatch" style={{ background: value }} />
              </button>
            ))}
          </Choices>
          <Choices {...choices('size')} name="Line width" icon={bar(size)}>
            {sizes.map(([name, factor], index) => (
              <button
                key={name}
                className="icon"
                title={name}
                aria-label={name}
                aria-pressed={size === index}
                onClick={() => {
                  setSize(index)
                  restyle({ width: factor * unit })
                  setPanel('')
                }}
              >
                {bar(index)}
              </button>
            ))}
          </Choices>
          <button
            className="icon"
            title={`Undo (${shortcut('Mod-z')})`}
            aria-label="Undo"
            disabled={!index}
            onClick={() => void travel(-1)}
          >
            <Undo2 />
          </button>
          <button
            className="icon"
            title={`Redo (${shortcut('Mod-Shift-z')})`}
            aria-label="Redo"
            disabled={index >= stack.length - 1}
            onClick={() => void travel(1)}
          >
            <Redo2 />
          </button>
          <button
            className="icon"
            title={selected ? 'Delete selected (⌫)' : 'Delete all marks'}
            aria-label={selected ? 'Delete selected' : 'Delete all marks'}
            disabled={!drawn}
            onClick={() => remove(true)}
          >
            <Trash2 />
          </button>
          {loaded?.annotated && (
            <button
              className="icon"
              title={original ? 'Show drawing' : 'Show original'}
              aria-label="Show original"
              aria-pressed={original}
              onClick={() => setOriginal((value) => !value)}
            >
              {original ? <EyeOff /> : <Eye />}
            </button>
          )}
          <button
            className="annotator-save"
            title="Save a copy with your drawing. The original stays unchanged."
            aria-busy={busy}
            disabled={!loaded || busy || !dirty}
            onClick={() => void finish()}
          >
            <span>Save</span>
            {busy && <LoaderCircle className="animate-spin" />}
          </button>
          <button className="icon" title="Close" aria-label="Close" onClick={requestClose}>
            <X />
          </button>
        </div>
        <div
          className="annotator-island annotator-confirm"
          role="group"
          aria-label="Unsaved drawing"
          inert={!confirming}
        >
          <span>Discard your drawing?</span>
          <button onClick={() => setConfirming(false)}>Keep drawing</button>
          <button className="annotator-discard" onClick={close}>
            Discard
          </button>
        </div>
      </div>
    </dialog>
  )
}
