import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { closeOnBackdrop } from './backdrop'
import { closeRemoved, openDialog } from './dialogs'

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
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    motion = dialog.animate(
      [
        { height: from + 'px', overflow: 'hidden' },
        { height: height + 'px', overflow: 'hidden' },
      ],
      { duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' },
    )
  })
  observer.observe(dialog.firstElementChild!)
  return () => observer.disconnect()
}

// Every dialog of the app. A `list` keeps its place at the top while what it
// lists changes. An element marked with data-focus gets the focus.
export function Modal({
  title,
  close,
  children,
  size,
}: {
  title: string
  close: () => void
  children: ReactNode
  size?: 'large' | 'list'
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const latest = useRef(close)
  latest.current = close
  useLayoutEffect(() => {
    const dialog = ref.current!
    const closeDialog = openDialog(dialog)
    const target = dialog.querySelector<HTMLElement>('[data-focus]')
    target?.focus({ preventScroll: true })
    if (target instanceof HTMLInputElement) target.select()
    const release = closeOnBackdrop(dialog, () => latest.current())
    const settle = smoothHeight(dialog)
    return () => {
      release()
      settle()
      closeRemoved(dialog, closeDialog)
    }
  }, [])
  return createPortal(
    <dialog
      className={'dialog folio-dialog' + (size ? ' ' + size : '')}
      aria-label={title}
      ref={ref}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon" title="Close" aria-label="Close" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}
