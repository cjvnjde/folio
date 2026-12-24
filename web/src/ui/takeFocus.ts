// Whether the last thing that was pressed was a key.
let keys = false
// The editor's own tests run without a page.
const page = globalThis.document as Document | undefined
page?.addEventListener('keydown', () => (keys = true), true)
page?.addEventListener('pointerdown', () => (keys = false), true)

/**
 * Moves the focus to a button that has just appeared. Browsers would draw a ring around it
 * whenever the focus comes from a text field, also after a tap.
 */
export function takeFocus(element: HTMLElement | null | undefined) {
  element?.focus({ preventScroll: true, focusVisible: keys })
}

/** Moves the focus out of a text. Safari can go on showing the caret there. */
export function leaveText(element: HTMLElement | null) {
  if (!element) return
  element.focus({ preventScroll: true })
  getSelection()?.removeAllRanges()
}
