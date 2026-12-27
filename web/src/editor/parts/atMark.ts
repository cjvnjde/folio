import type { ReactNode } from 'react'
import { render, unmount } from './reactWidget'

/** What a menu or a popover needs that opens at a mark in the text. */
export interface AtMark {
  button: HTMLElement
  /** For its `Root`. */
  root: {
    open: boolean
    onOpenChange: (open: boolean) => void
    onOpenChangeComplete: (open: boolean) => void
  }
  /** For its `Popup`. */
  finalFocus: () => false
}

let shown: { button: HTMLElement; close: () => void; gone: () => void } | undefined

/**
 * Opens a menu or a popover at a button in the text, such as the icon of a callout. A second press
 * closes it. It is only drawn when someone asks for it, since a note can have many such buttons.
 */
export function openAtMark(button: HTMLElement, back: () => void, draw: (mark: AtMark) => ReactNode) {
  if (shown?.button === button) return shown.close()
  shown?.close()
  const host = document.createElement('span')
  const show = (open: boolean) => {
    button.setAttribute('aria-expanded', String(open))
    const root = {
      open,
      onOpenChange: (open: boolean) => open || mark.close(),
      onOpenChangeComplete: (open: boolean) => open || unmount(host),
    }
    const finalFocus = () => {
      back()
      return false as const
    }
    render(host, draw({ button, root, finalFocus }))
  }
  const mark = {
    button,
    close() {
      if (shown === mark) shown = undefined
      show(false)
    },
    gone() {
      shown = undefined
      unmount(host)
      // The editor is in the middle of the change that removes the mark.
      queueMicrotask(back)
    },
  }
  shown = mark
  show(true)
}

/**
 * What is open at a button that goes away. `close` lets it fade out, and `gone` takes it away at
 * once, for when there is nothing left that it could stand at.
 */
export const openedAt = (button: HTMLElement) => (shown?.button === button ? shown : undefined)
