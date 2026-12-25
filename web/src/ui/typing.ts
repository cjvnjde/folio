import { useCallback, useEffect, useState, useSyncExternalStore, type TouchEvent } from 'react'
import { flushSync } from 'react-dom'

const coarse = () => matchMedia('(pointer: coarse)')
const watchTouch = (update: () => void) => {
  const touch = coarse()
  touch.addEventListener('change', update)
  return () => touch.removeEventListener('change', update)
}
/** Whether the screen is mainly used by touch. */
export const useTouch = () => useSyncExternalStore(watchTouch, () => coarse().matches)

/** How a phone asked for a menu over text: with a long press, or by letting go
    of a selection handle. Android sends the second as a mouse that pressed no
    button, from the middle of the selection. */
export function touchMenu(event: MouseEvent) {
  if ((event as PointerEvent).pointerType === 'touch') return 'press'
  return event.button !== 2 && coarse().matches ? 'handle' : null
}

/** Whether the browser may check the spelling. The page says so for every field without a
    setting of its own, and CodeMirror has one. */
export const spellchecked = () => document.documentElement.getAttribute('spellcheck') !== 'false'

/** A context menu keeps each touch to itself while it waits for a long press.
    The same touch can still become the swipe that moves the file tree. */
export function shareTouch(event: TouchEvent) {
  event.stopPropagation = () => {}
}

// Browsers don't say when a touch keyboard is open. It takes far more of the
// page than their own bars do, so compare with the tallest the page has been
// at this width, which changes when the phone turns.
export function keyboardMeter() {
  const tallest = new Map<number, number>()
  return (width: number, height: number) => {
    const full = Math.max(height, tallest.get(width) ?? 0)
    tallest.set(width, full)
    return full - height > 150
  }
}

// The last state of the touch keyboard, and whether keys arrive without it: from
// a keyboard that is attached, or one that floats over the page.
const keyboard = { open: false, attached: false }
const keyboardWatchers = new Set<() => void>()
const watchKeyboard = (update: () => void) => {
  keyboardWatchers.add(update)
  return () => void keyboardWatchers.delete(update)
}
/** Whether a touch keyboard is open. */
export const useKeyboardOpen = () => useSyncExternalStore(watchKeyboard, () => keyboard.open)

/** Whether a touch keyboard is closed and would come up with the focus. What
    only shows something then leaves the focus alone. */
export const keyboardClosed = () => coarse().matches && !keyboard.open && !keyboard.attached

// The title and the fields inside a note are part of writing it.
const writing = () => {
  const field = document.activeElement
  return !!field?.closest('.folio-editor') && !field.closest('.folio-find')
}

/** Whether the note is being written with a touch keyboard, how much of the
    page that keyboard covers and pushes out at the top, and a way to leave
    before the focus moves. */
export function useTouchTyping() {
  const [typing, setTyping] = useState(false)
  const [covered, setCovered] = useState(0)
  const [pushed, setPushed] = useState(0)
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    const touch = coarse()
    const meter = keyboardMeter()
    let timer = 0
    const focus = () => setTyping(keyboard.open && writing())
    // The focus is nowhere for a moment while it moves between two fields.
    const blur = () => {
      clearTimeout(timer)
      timer = window.setTimeout(focus)
    }
    const measure = () => {
      const { height, scale, offsetTop } = view
      const page = document.documentElement
      const open = meter(page.clientWidth, height * scale) && touch.matches
      const changed = keyboard.open !== open
      keyboard.open = open
      if (open) keyboard.attached = false
      if (changed) for (const update of keyboardWatchers) update()
      // Chrome makes the page shorter. Safari puts the keyboard over it, and
      // moves the page up when the field would be behind it.
      const hidden = page.clientHeight - height - offsetTop
      const plain = open && scale === 1
      // Newer ones make it shorter as well, and still move it for nothing.
      if (plain && hidden <= 0 && window.scrollY) window.scrollTo(0, 0)
      setCovered(plain ? Math.max(0, Math.round(hidden)) : 0)
      setPushed(plain ? Math.max(0, Math.round(offsetTop)) : 0)
      focus()
    }
    const key = (event: KeyboardEvent) => {
      // The app sends an Escape of its own. See BackCloses.
      if (event.isTrusted) keyboard.attached = !keyboard.open
    }
    measure()
    view.addEventListener('resize', measure)
    view.addEventListener('scroll', measure)
    document.addEventListener('focusin', focus)
    document.addEventListener('focusout', blur)
    document.addEventListener('keydown', key, true)
    return () => {
      clearTimeout(timer)
      view.removeEventListener('resize', measure)
      view.removeEventListener('scroll', measure)
      document.removeEventListener('focusin', focus)
      document.removeEventListener('focusout', blur)
      document.removeEventListener('keydown', key, true)
    }
  }, [])
  const leave = useCallback(() => flushSync(() => setTyping(false)), [])
  return { typing, covered, pushed, leave }
}
