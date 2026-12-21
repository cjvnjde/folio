import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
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
import type { Entry } from '../types'
import {
  bounds,
  drawShape,
  embed,
  extract,
  font,
  fontSize,
  hit,
  moveShape,
  thin,
  isStroke,
  type Label,
  type Shape,
  type Tool,
} from './annotations'
import './annotator.css'

type Mode = Tool | 'select'
type Point = [number, number]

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

interface Loaded {
  // The picture under the drawing: the original when the link already
  // points to a saved drawing whose original is still in the vault.
  base: Entry
  image: ImageBitmap
  url: string
  shapes: Shape[]
  annotated: boolean
  lost: boolean
}

interface TextDraft {
  at: Point
  value: string
  index: number | null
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
  const canvas = useRef<HTMLCanvasElement>(null)
  const [loaded, setLoaded] = useState<Loaded>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>('arrow')
  const [color, setColor] = useState(colors[0][0])
  const [size, setSize] = useState(1)
  const [history, setHistory] = useState<{ stack: Shape[][]; index: number }>({ stack: [[]], index: 0 })
  const [selected, setSelected] = useState<number | null>(null)
  const [original, setOriginal] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [text, setText] = useState<TextDraft | null>(null)
  const [scale, setScale] = useState(0)
  const shapes = history.stack[history.index]
  const dirty = shapes !== history.stack[0]
  const latest = useRef({ shapes, selected, text, scale })
  latest.current = { shapes, selected, text, scale }
  const gesture = useRef<
    | { kind: 'draw'; shape: Shape; start: Point }
    | { kind: 'move'; index: number; start: Point; origin: Shape; moved: boolean }
    | null
  >(null)

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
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
      const image = await createImageBitmap(blob)
      signal.throwIfAborted()
      url = URL.createObjectURL(blob)
      const shapes = annotated ? data!.shapes : []
      setHistory({ stack: [shapes], index: 0 })
      setLoaded({ base: annotated ? source : entry, image, url, shapes, annotated, lost: !!data && !annotated })
    })().catch((err: unknown) => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : 'The picture could not be loaded.')
    })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [])

  // Fit the picture in the stage. Small pictures may grow to twice their size.
  useLayoutEffect(() => {
    const element = stage.current
    if (!element || !loaded) return
    const fit = () => {
      const { width, height } = element.getBoundingClientRect()
      const next = Math.min((width - 2) / loaded.image.width, (height - 2) / loaded.image.height, 2)
      setScale(next > 0 ? next : 0)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [loaded])

  const unit = loaded ? Math.max(1, Math.max(loaded.image.width, loaded.image.height) / 500) : 1
  const width = sizes[size][1] * unit

  function measure(shape: Label) {
    const context = canvas.current?.getContext('2d')
    if (!context) return 0
    context.save()
    context.font = font(shape)
    const widest = Math.max(...shape.text.split('\n').map((line) => context.measureText(line).width))
    context.restore()
    return widest
  }

  function paint() {
    const element = canvas.current
    const { shapes, selected, text, scale } = latest.current
    if (!element || !loaded || !scale) return
    const ratio = window.devicePixelRatio || 1
    const w = Math.round(loaded.image.width * scale),
      h = Math.round(loaded.image.height * scale)
    if (element.width !== Math.round(w * ratio) || element.height !== Math.round(h * ratio)) {
      element.width = Math.round(w * ratio)
      element.height = Math.round(h * ratio)
    }
    const context = element.getContext('2d')!
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, element.width, element.height)
    context.setTransform(ratio * scale, 0, 0, ratio * scale, 0, 0)
    shapes.forEach((shape, index) => {
      if (text?.index !== index) drawShape(context, shape)
    })
    const current = gesture.current
    if (current?.kind === 'draw') drawShape(context, current.shape)
    if (selected !== null && shapes[selected]) {
      const box = bounds(shapes[selected], measure)
      const pad = 5 / scale
      context.save()
      context.strokeStyle = getComputedStyle(element).getPropertyValue('--accent') || '#2268bd'
      context.lineWidth = 1.5 / scale
      context.setLineDash([5 / scale, 4 / scale])
      context.strokeRect(box.left - pad, box.top - pad, box.right - box.left + pad * 2, box.bottom - box.top + pad * 2)
      context.restore()
    }
  }
  useLayoutEffect(paint)

  function commit(next: Shape[]) {
    setHistory(({ stack, index }) => ({ stack: [...stack.slice(0, index + 1), next], index: index + 1 }))
  }
  function undo() {
    setSelected(null)
    setHistory((value) => ({ ...value, index: Math.max(0, value.index - 1) }))
  }
  function redo() {
    setSelected(null)
    setHistory((value) => ({ ...value, index: Math.min(value.stack.length - 1, value.index + 1) }))
  }
  function remove(index: number) {
    commit(shapes.filter((_, i) => i !== index))
    setSelected(null)
  }
  function choose(next: Mode) {
    finishText()
    setMode(next)
    if (next !== 'select') setSelected(null)
  }
  // Restyle the selected shape, and use the style for the next ones.
  function restyle(change: Partial<Pick<Shape, 'color' | 'width'>>) {
    if (selected === null || !shapes[selected]) return
    commit(shapes.map((shape, i) => (i === selected ? ({ ...shape, ...change } as Shape) : shape)))
  }

  function point(event: { clientX: number; clientY: number }): Point {
    const rect = canvas.current!.getBoundingClientRect()
    const { width: w, height: h } = loaded!.image
    return [
      Math.max(0, Math.min(w, ((event.clientX - rect.left) / rect.width) * w)),
      Math.max(0, Math.min(h, ((event.clientY - rect.top) / rect.height) * h)),
    ]
  }

  function constrain(kind: Shape['kind'], start: Point, end: Point, shift: boolean): Point {
    if (!shift) return end
    const dx = end[0] - start[0],
      dy = end[1] - start[1]
    if (kind === 'arrow') {
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
      const length = Math.hypot(dx, dy)
      return [start[0] + Math.cos(angle) * length, start[1] + Math.sin(angle) * length]
    }
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    return [start[0] + Math.sign(dx || 1) * side, start[1] + Math.sign(dy || 1) * side]
  }

  function startText(at: Point, index: number | null) {
    const shape = index === null ? undefined : shapes[index]
    setSelected(null)
    setText({ at: shape?.kind === 'text' ? shape.at : at, value: shape?.kind === 'text' ? shape.text : '', index })
    if (shape) {
      setColor(shape.color)
      const nearest = sizes.reduce(
        (best, [, factor], i) => (Math.abs(factor * unit - shape.width) < Math.abs(sizes[best][1] * unit - shape.width) ? i : best),
        0,
      )
      setSize(nearest)
    }
  }
  // Keep shortcuts working once the text box or a clicked control goes away.
  function refocus() {
    const active = document.activeElement
    if (!active || active === document.body || !dialog.current?.contains(active))
      dialog.current?.focus({ preventScroll: true })
  }
  function finishText() {
    const draft = latest.current.text
    if (!draft) return
    latest.current.text = null
    setText(null)
    requestAnimationFrame(refocus)
    const value = draft.value.replace(/\s+$/, '')
    const current = latest.current.shapes
    if (draft.index === null) {
      if (value) commit([...current, { kind: 'text', at: draft.at, text: value, color, width }])
    } else if (!value) commit(current.filter((_, i) => i !== draft.index))
    else {
      const old = current[draft.index]
      if (old?.kind === 'text' && (old.text !== value || old.color !== color || old.width !== width))
        commit(current.map((shape, i) => (i === draft.index ? { ...old, text: value, color, width } : shape)))
    }
  }

  function down(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (event.button !== 0 || !loaded) return
    if (mode !== 'text') dialog.current?.focus({ preventScroll: true })
    if (text) {
      finishText()
      return
    }
    const at = point(event)
    const slack = 8 / scale
    if (mode === 'select') {
      const index = hit(shapes, at, slack, measure)
      setSelected(index >= 0 ? index : null)
      if (index < 0) return
      gesture.current = { kind: 'move', index, start: at, origin: shapes[index], moved: false }
    } else if (mode === 'text') {
      event.preventDefault()
      const index = hit(shapes, at, slack, measure)
      startText(at, index >= 0 && shapes[index].kind === 'text' ? index : null)
      return
    } else {
      const shape: Shape =
        mode === 'pen' || mode === 'marker'
          ? { kind: mode, points: [at], color, width: mode === 'marker' ? width * 4 : width }
          : { kind: mode, from: at, to: at, color, width }
      gesture.current = { kind: 'draw', shape, start: at }
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  function move(event: ReactPointerEvent<HTMLCanvasElement>) {
    const current = gesture.current
    if (!current) return
    const at = point(event)
    if (current.kind === 'move') {
      const dx = at[0] - current.start[0],
        dy = at[1] - current.start[1]
      current.moved ||= Math.hypot(dx, dy) * scale > 2
      if (!current.moved) return
      latest.current.shapes = shapes.map((shape, i) => (i === current.index ? moveShape(current.origin, dx, dy) : shape))
      paint()
      return
    }
    const { shape } = current
    if (isStroke(shape)) {
      const events = 'getCoalescedEvents' in event.nativeEvent ? event.nativeEvent.getCoalescedEvents() : []
      for (const item of events.length ? events : [event.nativeEvent]) shape.points.push(point(item))
    } else if (shape.kind !== 'text') shape.to = constrain(shape.kind, current.start, at, event.shiftKey)
    paint()
  }
  function up(event: ReactPointerEvent<HTMLCanvasElement>) {
    const current = gesture.current
    gesture.current = null
    if (!current) return
    if (current.kind === 'move') {
      if (current.moved) commit(latest.current.shapes)
      return
    }
    const { shape } = current
    if (isStroke(shape)) {
      commit([...shapes, { ...shape, points: thin(shape.points, Math.max(0.5, unit / 2)) }])
    } else if (shape.kind !== 'text') {
      if (event.type === 'pointerup' && Math.hypot(shape.to[0] - shape.from[0], shape.to[1] - shape.from[1]) * scale > 4)
        commit([...shapes, shape])
      else paint()
    }
  }

  function keys(event: React.KeyboardEvent) {
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && key === 'z') {
      if (event.shiftKey) redo()
      else undo()
    } else if (mod && key === 'y') redo()
    else if ((event.key === 'Backspace' || event.key === 'Delete') && selected !== null) remove(selected)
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

  async function finish() {
    if (!loaded || busy) return
    finishText()
    const final = latest.current.shapes
    if (!final.length) {
      if (loaded.annotated) restore(loaded.base)
      else close()
      return
    }
    setBusy(true)
    setError('')
    try {
      const { image, base } = loaded
      const output = document.createElement('canvas')
      output.width = image.width
      output.height = image.height
      const context = output.getContext('2d')!
      context.drawImage(image, 0, 0)
      for (const shape of final) drawShape(context, shape)
      const jpeg = /\.jpe?g$/i.test(base.path)
      const type = jpeg ? 'image/jpeg' : 'image/png'
      const blob = await new Promise<Blob | null>((done) => output.toBlob(done, type, 0.92))
      if (!blob) throw new Error('The picture could not be encoded.')
      const bytes = embed(new Uint8Array(await blob.arrayBuffer()), {
        version: 1,
        original: { id: base.id, path: base.path },
        shapes: final,
      })
      const name = base.path.slice(base.path.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '')
      await save(new File([bytes as Uint8Array<ArrayBuffer>], `${name}-drawing.${jpeg ? 'jpg' : 'png'}`, { type }))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The drawing could not be saved.')
      setBusy(false)
    }
  }

  const textShape = text && { width }
  const baseName = loaded?.base.path.slice(loaded.base.path.lastIndexOf('/') + 1)
  return (
    <dialog
      ref={dialog}
      className="dialog folio-dialog large annotator"
      tabIndex={-1}
      aria-label="Draw on image"
      onCancel={(event) => {
        event.preventDefault()
        if (text) setText(null)
        else if (selected !== null) setSelected(null)
        else requestClose()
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
                  const shape = selected === null ? undefined : shapes[selected]
                  restyle({ width: factor * unit * (shape?.kind === 'marker' ? 4 : 1) })
                }}
              >
                <span style={{ height: 1 + index * 2 }} />
              </button>
            ))}
          </div>
          <div className="annotator-group">
            <button className="icon" title="Undo (⌘Z)" aria-label="Undo" disabled={!history.index} onClick={undo}>
              <Undo2 />
            </button>
            <button
              className="icon"
              title="Redo (⇧⌘Z)"
              aria-label="Redo"
              disabled={history.index === history.stack.length - 1}
              onClick={redo}
            >
              <Redo2 />
            </button>
            <button
              className="icon"
              title="Delete selected (⌫)"
              aria-label="Delete selected"
              disabled={selected === null}
              onClick={() => selected !== null && remove(selected)}
            >
              <Trash2 />
            </button>
          </div>
          {loaded && (shapes.length > 0 || loaded.annotated) && (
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
              style={{ width: loaded.image.width * scale, height: loaded.image.height * scale }}
            >
              <img src={loaded.url} alt={original ? 'Original picture' : ''} draggable={false} />
              <canvas
                ref={canvas}
                hidden={original}
                data-mode={mode}
                onPointerDown={down}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onDoubleClick={(event) => {
                  if (mode !== 'select') return
                  const index = hit(shapes, point(event), 8 / scale, measure)
                  if (index >= 0 && shapes[index].kind === 'text') startText(shapes[index].at, index)
                }}
              />
              {text && textShape && (
                <textarea
                  className="annotator-text"
                  autoFocus
                  rows={1}
                  aria-label="Text on image"
                  value={text.value}
                  style={{
                    left: text.at[0] * scale,
                    top: text.at[1] * scale,
                    color,
                    font: font({ width: textShape.width * scale }),
                    lineHeight: 1.2,
                    minWidth: fontSize(textShape) * scale * 4,
                  }}
                  onChange={(event) => {
                    const value = event.target.value
                    setText((draft) => draft && { ...draft, value })
                  }}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      finishText()
                    } else if (event.key === 'Escape') {
                      event.preventDefault()
                      latest.current.text = null
                      setText(null)
                      requestAnimationFrame(refocus)
                    }
                  }}
                  onBlur={finishText}
                  // Typing replaces an existing label; Shift+Enter adds a line.
                  onFocus={(event) => event.currentTarget.select()}
                  ref={(element) => {
                    if (!element) return
                    element.style.height = '0'
                    element.style.height = element.scrollHeight + 'px'
                    element.style.width = '0'
                    element.style.width = element.scrollWidth + 4 + 'px'
                  }}
                />
              )}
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
              <span className={error && loaded ? 'annotator-error' : 'muted'} role={error && loaded ? 'alert' : undefined}>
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
              <button className="secondary" disabled={busy} onClick={requestClose}>
                Cancel
              </button>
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
