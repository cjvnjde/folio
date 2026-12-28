import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, X } from 'lucide-react'
import { closeOnBackdrop } from './backdrop'
import { closeRemoved, openDialog } from './dialogs'
import { isStill, timing } from './motion'

// A dialog that gets more or less content grows to its new height instead of
// jumping there. This runs after layout and before the browser paints.
function smoothHeight(dialog: HTMLDialogElement) {
  let motion: Animation | undefined
  let height = dialog.offsetHeight,
    screen = innerHeight
  const observer = new ResizeObserver(() => {
    const from = motion?.playState === 'running' ? dialog.offsetHeight : height
    motion?.cancel()
    height = dialog.offsetHeight
    const resized = screen !== innerHeight
    screen = innerHeight
    if (resized || Math.abs(height - from) < 2) return
    if (isStill()) return
    motion = dialog.animate(
      [
        { height: from + 'px', overflow: 'hidden' },
        { height: height + 'px', overflow: 'hidden' },
      ],
      timing,
    )
  })
  observer.observe(dialog.firstElementChild!)
  return {
    /** Takes the height that it has now without motion. */
    take: () => void (height = dialog.offsetHeight),
    stop: () => observer.disconnect(),
  }
}

/** How long a dialog waits for what it shows before it opens without it. */
const PATIENCE = 250

// Every dialog of the app. A `list` keeps its place at the top while what it
// lists changes. `areas` is a window of one size, with a list of its pages at the
// `side`, or `back` to that list. An element marked with data-focus gets the focus. With
// `waits`, what it shows is on its way: the dialog takes keys at once, but only appears with
// that, so that it opens in its real height.
export function Modal({
  title,
  label = title,
  close,
  back,
  side,
  children,
  size,
  waits = false,
}: {
  title: string
  /** The name of the dialog, when the title is the one of a page in it. */
  label?: string
  close: () => void
  back?: () => void
  side?: ReactNode
  children: ReactNode
  size?: 'large' | 'list' | 'areas'
  waits?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const smooth = useRef<ReturnType<typeof smoothHeight>>(undefined)
  const [patient, setPatient] = useState(waits)
  const hidden = patient && waits
  const latest = useRef(close)
  latest.current = close
  useLayoutEffect(() => {
    const dialog = ref.current!
    const closeDialog = openDialog(dialog)
    const target = dialog.querySelector<HTMLElement>('[data-focus]')
    target?.focus({ preventScroll: true })
    if (target instanceof HTMLInputElement) target.select()
    const release = closeOnBackdrop(dialog, () => latest.current())
    const { stop } = (smooth.current = smoothHeight(dialog))
    return () => {
      release()
      stop()
      closeRemoved(dialog, closeDialog)
    }
  }, [])
  useLayoutEffect(() => {
    if (hidden) return
    setPatient(false)
    smooth.current!.take()
  }, [hidden])
  useEffect(() => {
    if (!patient) return
    const timer = setTimeout(() => setPatient(false), PATIENCE)
    return () => clearTimeout(timer)
  }, [patient])
  const body = (
    <div className="dialog-body">
      <header>
        {back && (
          <button
            type="button"
            className="icon dialog-back"
            title="Back"
            aria-label="Back"
            autoFocus
            onClick={back}
          >
            <ArrowLeft />
          </button>
        )}
        <h2>{title}</h2>
        <button type="button" className="icon" title="Close" aria-label="Close" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </div>
  )
  return createPortal(
    <dialog
      className={'dialog folio-dialog' + (size ? ' ' + size : '') + (hidden ? ' is-waiting' : '')}
      aria-label={label}
      ref={ref}
      onCancel={(event) => {
        // A file selector in the dialog also sends this when it closes without a file.
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        ;(back ?? close)()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {size === 'areas' ? (
        <div className="dialog-areas">
          {side}
          {body}
        </div>
      ) : (
        body
      )}
    </dialog>,
    document.body,
  )
}
