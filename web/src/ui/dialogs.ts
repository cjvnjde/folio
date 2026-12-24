import { useSyncExternalStore } from 'react'

// The modal dialogs that are open, the one on top last.
let stack: readonly HTMLDialogElement[] = []
const listeners = new Set<() => void>()

function change(next: typeof stack) {
  stack = next
  listeners.forEach((listener) => listener())
}

/** Opens a modal dialog over the page. The result closes it. */
export function openDialog(dialog: HTMLDialogElement) {
  dialog.showModal()
  change([...stack, dialog])
  return () => {
    change(stack.filter((other) => other !== dialog))
    dialog.close()
  }
}

/** The dialog on top. Nothing outside of it can be seen well or clicked. */
export const useTopDialog = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => stack.at(-1),
  )

/**
 * Lets a closed dialog fade and then removes it. It only is a picture from now on: the
 * page behind it can be used at once. A popover is the one thing that stays above the page
 * without blocking it, and keeps the backdrop.
 */
export async function fadeOut(dialog: HTMLDialogElement) {
  dialog.inert = true
  dialog.popover = 'manual'
  dialog.showPopover()
  await Promise.allSettled(dialog.getAnimations().map((animation) => animation.finished))
  dialog.remove()
}

/** Closes a dialog that React is about to remove, and shows it until it has faded. */
export function closeRemoved(dialog: HTMLDialogElement, close: () => void) {
  // What is not shown forgets how far it was scrolled.
  const scrolled = [dialog, ...dialog.querySelectorAll('*')].flatMap((element) =>
    element.scrollTop ? [{ element, top: element.scrollTop }] : [],
  )
  close()
  // React removes it right after this, and the browser paints only after both.
  queueMicrotask(() => {
    if (dialog.isConnected) return
    document.body.append(dialog)
    void fadeOut(dialog)
    for (const { element, top } of scrolled) element.scrollTop = top
  })
}
