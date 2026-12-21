import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ActiveSelection,
  Canvas,
  Ellipse,
  FabricImage,
  IText,
  Path,
  PencilBrush,
  Rect,
  StaticCanvas,
  util,
  type FabricObject,
} from 'fabric'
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
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import { closeOnBackdrop } from '../backdrop'
import type { Entry } from '../types'
import { embed, extract } from './annotations'
import './annotator.css'

type Mode = 'select' | 'arrow' | 'rect' | 'ellipse' | 'pen' | 'marker' | 'text'
type Point = { x: number; y: number }

const tools: { mode: Mode; label: string; key: string; icon: typeof Pencil }[] = [
  { mode: 'select', label: 'Select and move', key: 'V', icon: MousePointer2 },
  { mode: 'arrow', label: 'Arrow', key: 'A', icon: ArrowUpRight },
  { mode: 'rect', label: 'Rectangle', key: 'R', icon: Square },
  { mode: 'ellipse', label: 'Ellipse', key: 'O', icon: Circle },
  { mode: 'pen', label: 'Pen', key: 'P', icon: Pencil },
  { mode: 'marker', label: 'Highlighter', key: 'H', icon: Highlighter },
  { mode: 'text', label: 'Text', key: 'T', icon: Type },
]
const colors = [
  ['#e5383b', 'Red'],
  ['#f77f00', 'Orange'],
  ['#ffd60a', 'Yellow'],
  ['#2a9d4b', 'Green'],
  ['#2f7fe0', 'Blue'],
  ['#9b5de5', 'Purple'],
  ['#111111', 'Black'],
  ['#ffffff', 'White'],
]
const sizes = [
  ['Thin', 1.5],
  ['Medium', 3],
  ['Thick', 6],
] as const
// Highlighter strokes are wider and let the picture show through.
const marker = { opacity: 0.4, widen: 4 }

function rgba(hex: string, alpha: number) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return `rgba(${r},${g},${b},${alpha})`
}
// A contrasting outline keeps text readable on any background.
function outline(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.85)'
}
const textStyle = (color: string, width: number) => ({
  fill: color,
  fontSize: width * 5,
  fontFamily: 'system-ui, sans-serif',
  fontWeight: 600,
  stroke: outline(color),
  strokeWidth: width * 0.9,
  strokeLineJoin: 'round' as const,
  paintFirst: 'stroke' as const,
})

// A shaft that stops under a filled head, so its round cap never shows.
function arrow(from: Point, to: Point, color: string, width: number) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x)
  const head = Math.max(10, width * 4)
  const back = Math.min(Math.hypot(to.x - from.x, to.y - from.y), head * 0.8)
  const wing = (side: number) =>
    `${to.x - head * Math.cos(angle + side)} ${to.y - head * Math.sin(angle + side)}`
  const d =
    `M ${from.x} ${from.y} L ${to.x - Math.cos(angle) * back} ${to.y - Math.sin(angle) * back} ` +
    `M ${to.x} ${to.y} L ${wing(-0.45)} L ${wing(0.45)} Z`
  return new Path(d, {
    stroke: color,
    fill: color,
    strokeWidth: width,
    strokeLineCap: 'round',
    strokeLineJoin: 'round',
    strokeUniform: true,
  })
}

interface Loaded {
  // The picture under the drawing: the original when the link already
  // points to a saved drawing whose original is still in the vault.
  base: Entry
  image: HTMLImageElement
  url: string
  objects: Record<string, unknown>[]
  annotated: boolean
  lost: boolean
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
  const [loaded, setLoaded] = useState<Loaded>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>('arrow')
  const [color, setColor] = useState(colors[0][0])
  const [size, setSize] = useState(1)
  const [selected, setSelected] = useState(0)
  const [original, setOriginal] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [scale, setScale] = useState(0)
  // Snapshots of every mark as JSON; the first is the drawing as opened.
  const history = useRef({ stack: [] as string[], index: 0, restoring: false })
  const [, setRevision] = useState(0)
  const unit = loaded ? Math.max(1, Math.max(loaded.image.naturalWidth, loaded.image.naturalHeight) / 500) : 1
  const width = sizes[size][1] * unit
  const settings = useRef({ mode, color, width })
  settings.current = { mode, color, width }
  const { stack, index } = history.current
  const dirty = stack.length > 0 && stack[index] !== stack[0]

  const dismiss = useRef(() => {})
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    const release = closeOnBackdrop(element, () => dismiss.current())
    return () => {
      release()
      element.close()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let url = ''
    async function blobOf(id: string) {
      const response = await fetch(await assetURL(id), { signal })
      if (!response.ok) throw new Error('The picture could not be loaded.')
      return response.blob()
    }
    void (async () => {
      const linked = await blobOf(entry.id)
      const data = extract(new Uint8Array(await linked.arrayBuffer()))
      const live = (item?: Entry) => (item && item.kind === 'asset' && !item.deleted ? item : undefined)
      const source = data
        ? (live(entries.find((item) => item.id === data.original.id)) ??
          live(entries.find((item) => item.path === data.original.path)))
        : undefined
      const annotated = !!source && source.id !== entry.id
      const blob = annotated ? await blobOf(source.id) : linked
      url = URL.createObjectURL(blob)
      const image = new Image()
      image.src = url
      await image.decode()
      signal.throwIfAborted()
      setLoaded({
        base: annotated ? source : entry,
        image,
        url,
        objects: annotated ? data!.objects : [],
        annotated,
        lost: !!data && !annotated,
      })
    })().catch((err: unknown) => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'The picture could not be loaded.')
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
    const accent = getComputedStyle(dialog.current!).getPropertyValue('--accent').trim() || '#2268bd'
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
  function marks(canvas: Canvas): Record<string, unknown>[] {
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
    const accent = getComputedStyle(dialog.current!).getPropertyValue('--accent').trim() || '#2268bd'
    canvas.selectionColor = rgba('#7aa7e0', 0.15)
    canvas.selectionBorderColor = accent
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
    const clamp = (point: Point): Point => ({
      x: Math.max(0, Math.min(w, point.x)),
      y: Math.max(0, Math.min(h, point.y)),
    })
    let draft: { kind: 'arrow' | 'rect' | 'ellipse'; start: Point; end: Point; object: FabricObject } | null = null
    // A click that only ends text editing does not start another text.
    let finishing = false
    canvas.on('mouse:down:before', () => {
      const active = canvas.getActiveObject()
      finishing = active instanceof IText && active.isEditing
    })
    canvas.on('mouse:down', ({ scenePoint, target }) => {
      const { mode, color, width } = settings.current
      const at = clamp(scenePoint)
      if (mode === 'text') {
        if (target instanceof IText || finishing) return
        const text = new IText('', { left: at.x, top: at.y, originX: 'left', originY: 'top', ...textStyle(color, width) })
        prepare(text)
        canvas.add(text)
        canvas.setActiveObject(text)
        text.enterEditing()
        return
      }
      if (mode !== 'arrow' && mode !== 'rect' && mode !== 'ellipse') return
      const style = { stroke: color, strokeWidth: width, fill: 'transparent', strokeUniform: true }
      const position = { left: at.x, top: at.y, originX: 'left' as const, originY: 'top' as const }
      const object =
        mode === 'arrow'
          ? arrow(at, at, color, width)
          : mode === 'rect'
            ? new Rect({ ...position, ...style, width: 0, height: 0, strokeLineJoin: 'round' })
            : new Ellipse({ ...position, ...style, rx: 0, ry: 0 })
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
      // Shift keeps arrows at 45° steps and makes squares and circles.
      if (e.shiftKey && draft.kind === 'arrow') {
        const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
        const length = Math.hypot(dx, dy)
        end = clamp({ x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length })
      } else if (e.shiftKey) {
        const side = Math.max(Math.abs(dx), Math.abs(dy))
        end = clamp({ x: start.x + Math.sign(dx || 1) * side, y: start.y + Math.sign(dy || 1) * side })
      }
      draft.end = end
      const { color, width } = settings.current
      if (draft.kind === 'arrow') {
        canvas.remove(draft.object)
        draft.object = arrow(start, end, color, width)
        draft.object.set({ selectable: false, evented: false })
        canvas.add(draft.object)
      } else {
        const left = Math.min(start.x, end.x),
          top = Math.min(start.y, end.y)
        const size = { width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) }
        draft.object.set(
          draft.kind === 'rect' ? { left, top, ...size } : { left, top, rx: size.width / 2, ry: size.height / 2 },
        )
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
      if (mode === 'marker') path.set({ stroke: color, opacity: marker.opacity })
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
    brush.color = mode === 'marker' ? rgba(color, marker.opacity) : color
    brush.width = mode === 'marker' ? width * marker.widen : width
  }, [mode, color, width, loaded])

  function choose(next: Mode) {
    const active = board.current?.getActiveObject()
    if (active instanceof IText && active.isEditing) active.exitEditing()
    setMode(next)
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
          object.set({ strokeWidth: object.opacity < 1 ? change.width * marker.widen : change.width })
      }
      object.setCoords()
    }
    canvas.requestRenderAll()
    record()
  }
  function removeSelected() {
    const canvas = board.current
    const active = canvas?.getActiveObject()
    if (!canvas || !active || (active instanceof IText && active.isEditing)) return
    const objects = canvas.getActiveObjects()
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
    else if (event.key === 'Backspace' || event.key === 'Delete') removeSelected()
    else if (!mod && !event.altKey && tools.some((tool) => tool.key.toLowerCase() === key))
      choose(tools.find((tool) => tool.key.toLowerCase() === key)!.mode)
    else return
    event.preventDefault()
  }

  function requestClose() {
    if (busy) return
    if (dirty && !confirming) setConfirming(true)
    else close()
  }
  dismiss.current = requestClose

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
    let output: StaticCanvas | undefined
    try {
      const { image, base } = loaded
      // Render at the picture's own size, independent of the zoomed view.
      output = new StaticCanvas(undefined, {
        width: image.naturalWidth,
        height: image.naturalHeight,
        enableRetinaScaling: false,
        renderOnAddRemove: false,
      })
      output.backgroundImage = new FabricImage(image, { originX: 'left', originY: 'top', left: 0, top: 0 })
      output.add(...(await util.enlivenObjects<FabricObject>(objects)))
      const element = output.toCanvasElement(1)
      const jpeg = /\.jpe?g$/i.test(base.path)
      const type = jpeg ? 'image/jpeg' : 'image/png'
      const blob = await new Promise<Blob | null>((done) => element.toBlob(done, type, 0.92))
      if (!blob) throw new Error('The picture could not be encoded.')
      const bytes = embed(new Uint8Array(await blob.arrayBuffer()), {
        version: 1,
        original: { id: base.id, path: base.path },
        objects,
      })
      const name = base.path.slice(base.path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
      await save(new File([bytes as Uint8Array<ArrayBuffer>], `${name}-drawing.${jpeg ? 'jpg' : 'png'}`, { type }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The drawing could not be saved.')
      setBusy(false)
    } finally {
      void output?.dispose()
    }
  }

  const baseName = loaded?.base.path.slice(loaded.base.path.lastIndexOf('/') + 1)
  return (
    <dialog
      ref={dialog}
      className="dialog folio-dialog large annotator"
      tabIndex={-1}
      aria-label="Draw on image"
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
      <div>
        <header>
          <h2>Draw on image</h2>
          <button className="icon" title="Close" onClick={requestClose}>
            <X />
          </button>
        </header>
        <div className="annotator-tools" role="toolbar" aria-label="Drawing tools">
          <div className="annotator-group">
            {tools.map(({ mode: value, label, key, icon: Icon }) => (
              <button
                key={value}
                className="icon"
                title={`${label} (${key})`}
                aria-label={label}
                aria-pressed={mode === value}
                onClick={() => choose(value)}
              >
                <Icon />
              </button>
            ))}
          </div>
          <div className="annotator-group" role="radiogroup" aria-label="Color">
            {colors.map(([value, label]) => (
              <button
                key={value}
                className="annotator-color"
                role="radio"
                title={label}
                aria-label={label}
                aria-checked={color === value}
                style={{ '--swatch': value } as React.CSSProperties}
                onClick={() => {
                  setColor(value)
                  restyle({ color: value })
                }}
              />
            ))}
          </div>
          <div className="annotator-group" role="radiogroup" aria-label="Line width">
            {sizes.map(([label, factor], index) => (
              <button
                key={label}
                className="icon annotator-size"
                role="radio"
                title={label}
                aria-label={label}
                aria-checked={size === index}
                onClick={() => {
                  setSize(index)
                  restyle({ width: factor * unit })
                }}
              >
                <span style={{ height: 1 + index * 2 }} />
              </button>
            ))}
          </div>
          <div className="annotator-group">
            <button className="icon" title="Undo (⌘Z)" aria-label="Undo" disabled={!index} onClick={() => void travel(-1)}>
              <Undo2 />
            </button>
            <button
              className="icon"
              title="Redo (⇧⌘Z)"
              aria-label="Redo"
              disabled={index >= stack.length - 1}
              onClick={() => void travel(1)}
            >
              <Redo2 />
            </button>
            <button
              className="icon"
              title="Delete selected (⌫)"
              aria-label="Delete selected"
              disabled={!selected}
              onClick={removeSelected}
            >
              <Trash2 />
            </button>
          </div>
          {loaded && ((stack[index] ?? '[]') !== '[]' || loaded.annotated) && (
            <button
              className="annotator-original"
              aria-pressed={original}
              onClick={() => setOriginal((value) => !value)}
            >
              {original ? <EyeOff /> : <Eye />} {original ? 'Show drawing' : 'Show original'}
            </button>
          )}
        </div>
        <div className="annotator-stage" ref={stage}>
          {!loaded ? (
            error ? (
              <p role="alert">{error}</p>
            ) : (
              <LoaderCircle className="animate-spin" aria-label="Loading picture" />
            )
          ) : (
            <div
              className="annotator-canvas"
              style={{ width: loaded.image.naturalWidth * scale, height: loaded.image.naturalHeight * scale }}
            >
              <div ref={host} />
              {/* Covers the canvas, so nothing can be drawn while comparing. */}
              <img src={loaded.url} alt="Original picture" hidden={!original} draggable={false} />
            </div>
          )}
        </div>
        <footer className="annotator-footer">
          {confirming ? (
            <>
              <span>Discard your drawing?</span>
              <button className="secondary" onClick={() => setConfirming(false)}>
                Keep drawing
              </button>
              <button className="primary danger" onClick={close}>
                Discard
              </button>
            </>
          ) : (
            <>
              <span
                className={error && loaded ? 'annotator-error' : 'muted'}
                role={error && loaded ? 'alert' : undefined}
              >
                {error && loaded
                  ? error
                  : loaded?.lost
                    ? 'The original of this drawing is no longer in the vault. New marks go on top of the saved picture.'
                    : loaded?.annotated
                      ? `Editing the drawing on ${baseName}. The original stays unchanged.`
                      : 'Saving adds a copy with your drawing. The original stays unchanged.'}
              </span>
              {loaded?.annotated && (
                <button className="secondary" disabled={busy} onClick={() => restore(loaded.base)}>
                  Restore original
                </button>
              )}
              <button className="primary" disabled={!loaded || busy || !dirty} onClick={() => void finish()}>
                {busy && <LoaderCircle className="animate-spin" />} Save
              </button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  )
}
