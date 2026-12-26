import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { Popover } from '@base-ui/react/popover'
import { Eye, EyeOff, LoaderCircle, Redo2, Trash2, Undo2, X } from 'lucide-react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { BackCloses } from '../../ui/BackCloses'
import { closeOnBackdrop } from '../../ui/backdrop'
import { closeRemoved, openDialog } from '../../ui/dialogs'
import { shortcutLetter, keys as shortcut } from '../../ui/shortcuts'
import { colors, openPicture, renderPicture, sizes, unitOf, type Picture } from './drawing'
import { pens, select, shapes, text, tools, type Mode, type Tool } from './drawingTools'
import { useBoard } from './useBoard'
import './annotator.css'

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
  const [loaded, setLoaded] = useState<Picture>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<Mode>('pen')
  // The pen and shape that their buttons show and choose.
  const [recent, setRecent] = useState({ pen: pens[0], shape: shapes[0] })
  const [panel, setPanel] = useState<'' | 'pen' | 'shape' | 'color' | 'size'>('')
  const [color, setColor] = useState(colors[0][0])
  const [size, setSize] = useState(1)
  const [original, setOriginal] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [scale, setScale] = useState(0)
  const unit = loaded ? unitOf(loaded.image) : 1
  const { host, board, selected, drawn, dirty, canUndo, canRedo } = useBoard(dialog, loaded, {
    mode,
    color,
    width: sizes[size][1] * unit,
  })

  // Set when a press outside only closed the open choices.
  const absorbed = useRef(false)
  const load = useEffectEvent((signal: AbortSignal) => openPicture(entry, entries, assetURL, signal))
  useEffect(() => {
    const controller = new AbortController()
    let url = ''
    load(controller.signal)
      .then((picture) => {
        url = picture.url
        if (controller.signal.aborted) URL.revokeObjectURL(url)
        else setLoaded(picture)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(err))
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
    const { naturalWidth: w, naturalHeight: h } = loaded.image
    const fit = () => {
      // Layout size, not the on-screen box, which the opening animation scales.
      const { clientWidth: width, clientHeight: height } = element
      const next = Math.max(0, Math.min((width - 2) / w, (height - 2) / h, 2))
      setScale(next)
      if (next) board.current?.resize(next)
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => observer.disconnect()
  }, [loaded, board])

  function choose(next: Mode) {
    board.current?.endText()
    setMode(next)
    const pen = pens.find((tool) => tool.mode === next)
    const shape = shapes.find((tool) => tool.mode === next)
    if (pen) setRecent((value) => ({ ...value, pen }))
    if (shape) setRecent((value) => ({ ...value, shape }))
  }
  function keys(event: KeyboardEvent) {
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return
    const mod = event.metaKey || event.ctrlKey
    const key = shortcutLetter(event)
    if (mod && key === 'z') void (event.shiftKey ? board.current?.redo() : board.current?.undo())
    else if (mod && key === 'y') void board.current?.redo()
    else if (event.key === 'Backspace' || event.key === 'Delete') board.current?.remove()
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
  const dismiss = useEffectEvent(() => {
    if (absorbed.current || board.current?.endText()) return
    if (confirming) setConfirming(false)
    else requestClose()
  })
  useLayoutEffect(() => {
    const element = dialog.current!
    const closeDialog = openDialog(element)
    element.focus({ preventScroll: true })
    const release = closeOnBackdrop(element, () => dismiss())
    return () => {
      release()
      closeRemoved(element, closeDialog)
    }
  }, [])

  async function finish() {
    if (!loaded || !board.current || busy) return
    const objects = board.current.finish()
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
      setError(errorMessage(err))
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
        if (!board.current?.deselect()) requestClose()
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
            <div ref={host} onPointerDownCapture={() => setConfirming(false)} />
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
                  board.current?.restyle({ color: value })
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
                  board.current?.restyle({ width: factor * unit })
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
            disabled={!canUndo}
            onClick={() => void board.current?.undo()}
          >
            <Undo2 />
          </button>
          <button
            className="icon"
            title={`Redo (${shortcut('Mod-Shift-z')})`}
            aria-label="Redo"
            disabled={!canRedo}
            onClick={() => void board.current?.redo()}
          >
            <Redo2 />
          </button>
          <button
            className="icon"
            title={selected ? 'Delete selected (⌫)' : 'Delete all marks'}
            aria-label={selected ? 'Delete selected' : 'Delete all marks'}
            disabled={!drawn}
            onClick={() => board.current?.remove(true)}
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
