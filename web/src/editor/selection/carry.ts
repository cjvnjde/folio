import type { EditorView } from '@codemirror/view'
import { FRAME_ROOM, setOpen, shownSections } from '../folding/folds'
import { COLUMN } from '../text/lists'
import { dropPlace, foldsAround, type Place, type Rows } from './moveBlocks'

// Carries a picture or the selected blocks through the note with the pointer. A line marks
// where they would land.

// How many pixels the note scrolls in a millisecond while the pointer is near an edge.
const SPEED = 0.5

type Box = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>
interface Carry {
  /** Runs when the pointer has moved far enough to mean it. */
  start: () => void
  /** Gets the pointer and returns the line that marks the place there, or nothing. */
  over: (x: number, y: number) => Box | null
  /** Runs once. Without a drop, it was cancelled. */
  end: (drop: boolean) => void
  /** Runs instead of the others after a plain click, before the page learns of it. */
  click?: (event: PointerEvent) => void
}

/** Follows a pointer that went down on something to carry. Returns what stops that. */
export function carry(view: EditorView, down: PointerEvent, { start, over, end, click }: Carry) {
  const { scrollDOM } = view
  const root = document.documentElement
  const line = document.createElement('div')
  line.className = 'folio-drop-line'
  const events = new AbortController()
  const { signal } = events
  let started = false,
    frame = 0,
    scrolled = 0,
    x = 0,
    y = 0
  function place() {
    const { top, bottom } = scrollDOM.getBoundingClientRect()
    const box = over(x, Math.min(Math.max(y, top), bottom))
    line.hidden = !box
    if (box) {
      const shown = { ...box, top: Math.min(Math.max(box.top, top), bottom) }
      for (const side of ['left', 'top', 'width', 'height'] as const) line.style[side] = shown[side] + 'px'
    }
    // Near an edge the note scrolls, also while the pointer rests there.
    const way = y < top + 40 ? -1 : y > bottom - 70 ? 1 : 0
    const now = performance.now()
    if (way) {
      scrollDOM.scrollTop += way * SPEED * Math.min(now - scrolled, 50)
      frame = requestAnimationFrame(place)
    }
    scrolled = now
  }
  function finish(drop: boolean) {
    events.abort()
    cancelAnimationFrame(frame)
    line.remove()
    root.classList.remove('folio-moving-media')
    if (!started) return
    // The click that ends a drag has no other meaning. It comes right after pointerup, if at
    // all.
    const swallow = (event: MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('click', swallow, { capture: true, once: true })
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }))
    end(drop)
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== down.pointerId) return
      if (!started) {
        if (Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 6) return
        started = true
        root.classList.add('folio-moving-media')
        document.body.append(line)
        start()
      }
      ;({ clientX: x, clientY: y } = event)
      cancelAnimationFrame(frame)
      place()
    },
    { signal },
  )
  window.addEventListener(
    'pointerup',
    (event) => {
      if (event.pointerId !== down.pointerId) return
      finish(true)
      if (!started) click?.(event)
    },
    { signal, capture: true },
  )
  window.addEventListener('pointercancel', () => finish(false), { signal })
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      finish(false)
    },
    { signal, capture: true },
  )
  return () => finish(false)
}

/** The gap between two lines that is closest to the pointer, and whether it is over the upper one. */
export function gapAt(view: EditorView, y: number) {
  const { doc } = view.state
  const at = y - view.documentTop
  const { from, to, top, bottom } = view.lineBlockAtHeight(at)
  const lower = at > (top + bottom) / 2
  return {
    after: lower ? doc.lineAt(to).number : doc.lineAt(from).number - 1,
    over: lower && at <= bottom,
  }
}

// How long the pointer rests on a collapsed section until it opens.
const REST = 600

/** Finds the place for whole lines that are carried, and opens what is collapsed on the way. */
export function placer(view: EditorView, rows: () => Rows | null) {
  let resting: number | undefined
  let timer = 0
  const stop = () => {
    clearTimeout(timer)
    resting = undefined
  }
  function rest(y: number) {
    const line = view.lineBlockAtHeight(y - view.documentTop).from
    const closed = shownSections(view.state).find(
      ({ section, open }) => !open && !section.code && section.line === line,
    )
    if (resting === closed?.section.line) return
    stop()
    const own = rows()
    const number = closed && view.state.doc.lineAt(line).number
    if (!closed || !own || (number! >= own.first && number! <= own.last)) return
    resting = line
    timer = window.setTimeout(() => view.dispatch({ effects: setOpen.of({ line, open: true }) }), REST)
  }
  return {
    stop,
    at(y: number): Place | null {
      rest(y)
      const { after, over } = gapAt(view, y)
      const own = rows()
      return own && dropPlace(view.state, own, after, over)
    },
  }
}

/** The line that marks a place. It is as far in as what lands there. */
export function markPlace(view: EditorView, { after, prefix }: Place): Box {
  const { state, contentDOM, documentTop } = view
  const content = contentDOM.getBoundingClientRect(),
    style = getComputedStyle(contentDOM)
  const inset = foldsAround(state, after) * FRAME_ROOM
  const marks = prefix.split('> ')
  const indent = (marks.length - 1) * 16 + marks.join('').length * COLUMN * parseFloat(style.fontSize)
  const left = content.left + parseFloat(style.paddingLeft) + inset + indent
  const right = content.right - parseFloat(style.paddingRight) - inset
  const edge = after ? view.lineBlockAt(state.doc.line(after).to).bottom : 0
  return { left, top: documentTop + edge - 1, width: right - left, height: 3 }
}
