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

/**
 * Gives the focus back to what a button took it from, unless a key moved it. Android focuses a
 * button that is held, without a mousedown to prevent, and closes the keyboard for it.
 */
export function returnFocus({ relatedTarget }: { relatedTarget: EventTarget | null }) {
  if (!keys && relatedTarget instanceof HTMLElement) relatedTarget.focus({ preventScroll: true })
}

/**
 * Whether the focus is still with a menu that has closed, or nowhere, so that something else can
 * take it. A click can have put it into the note, or into the next menu.
 */
export function isLeft(button: Element | null, menu: string) {
  const focus = document.activeElement
  return !focus || focus === document.body || focus === button || !!focus.closest(`${menu}:not([data-open])`)
}

/** Moves the focus out of a text. Safari can go on showing the caret there. */
export function leaveText(element: HTMLElement | null) {
  if (!element) return
  element.focus({ preventScroll: true })
  getSelection()?.removeAllRanges()
}
