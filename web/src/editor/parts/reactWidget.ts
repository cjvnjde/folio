import type { ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'

const roots = new WeakMap<HTMLElement, Root>()

/** Draws React content in an element of a widget, or changes what is there. */
export function render(element: HTMLElement, content: ReactNode) {
  let root = roots.get(element)
  if (!root) {
    root = createRoot(element)
    roots.set(element, root)
  }
  root.render(content)
}

/** Draws it at once, for what is measured or placed right after that. */
export const renderNow = (element: HTMLElement, content: ReactNode) =>
  flushSync(() => render(element, content))

export function unmount(element: HTMLElement) {
  const root = roots.get(element)
  roots.delete(element)
  // React can be in the middle of the change that removes the widget.
  queueMicrotask(() => root?.unmount())
}
