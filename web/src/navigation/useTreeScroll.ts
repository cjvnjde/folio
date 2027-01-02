import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { isStill } from '../ui/motion'
import { useStableCallback } from '../ui/useStableCallback'

const EDGE = 2
const SETTLE_MS = 220

/** How wide a row's actual text extends from the start of the row, in pixels. */
function rowIntrinsicWidth(row: HTMLElement) {
  const label = row.querySelector<HTMLElement>('.fn-label, .fn-rename')
  if (!label) return row.scrollWidth
  const rowRect = row.getBoundingClientRect()
  const labelRect = label.getBoundingClientRect()
  const rtl = getComputedStyle(row).direction === 'rtl'
  const lead = rtl ? rowRect.right - labelRect.right : labelRect.left - rowRect.left
  // If layout rects aren't populated (e.g. jsdom), fall back to scrollWidth.
  if (rowRect.width === 0 && labelRect.width === 0) return row.scrollWidth
  return Math.ceil(Math.max(0, lead) + label.scrollWidth + 14)
}

/** Max intrinsic width among tree rows currently intersecting the vertical viewport. */
function visibleTreeWidth(view: HTMLElement, treeWrap: HTMLElement | null) {
  const minWidth = view.clientWidth
  if (!treeWrap) return minWidth
  const viewRect = view.getBoundingClientRect()
  let widest = minWidth
  for (const row of treeWrap.querySelectorAll<HTMLElement>('.fn-item')) {
    const rect = row.getBoundingClientRect()
    if (rect.bottom < viewRect.top - 36 || rect.top > viewRect.bottom + 36) continue
    const width = rowIntrinsicWidth(row)
    if (width > widest) widest = width
  }
  return widest
}

/**
 * Smarter horizontal scrolling for the file tree:
 * - Syncs `--view-w` to the scrollport width so sticky headers & quick lists stay viewport-wide.
 * - Toggles edge fade classes (`has-left`, `has-right`, `has-overflow`) on the shell without re-renders.
 * - Shields overflowing touch trees from Base UI's drawer swipe-to-close while keeping non-overflowing
 *   trees swipeable.
 * - Supports Shift+Wheel horizontal scrolling, hover edge nudges, keyboard/reveal auto-pan, and
 *   gentle auto-return when collapsing or scrolling vertically back into shallow rows.
 */
export function useTreeScroll({
  view,
  shell,
  treeWrap,
  rootKey,
  shown,
}: {
  view: RefObject<HTMLDivElement | null>
  shell: RefObject<HTMLDivElement | null>
  treeWrap: RefObject<HTMLDivElement | null>
  rootKey: string
  shown: boolean
}) {
  const settle = useRef<number | undefined>(undefined)

  const measure = useStableCallback(() => {
    const scroller = view.current
    const host = shell.current
    if (!scroller || !host) return
    const vw = scroller.clientWidth
    if (vw > 0) scroller.style.setProperty('--view-w', `${vw}px`)
    const sl = scroller.scrollLeft
    const maxSl = Math.max(0, scroller.scrollWidth - vw)
    const hasLeft = sl > EDGE
    const hasRight = maxSl - sl > EDGE
    const hasOverflow = maxSl > EDGE
    host.classList.toggle('has-left', hasLeft)
    host.classList.toggle('has-right', hasRight)
    host.classList.toggle('has-overflow', hasOverflow)
    const wrap = treeWrap.current
    if (wrap) {
      if (hasOverflow) wrap.setAttribute('data-base-ui-swipe-ignore', '')
      else wrap.removeAttribute('data-base-ui-swipe-ignore')
    }
  })

  // Reset scroll position to the top-left when drilling into or stepping out of a folder.
  const previousRoot = useRef(rootKey)
  useLayoutEffect(() => {
    const scroller = view.current
    if (previousRoot.current !== rootKey) {
      previousRoot.current = rootKey
      if (scroller) {
        scroller.scrollLeft = 0
        scroller.scrollTop = 0
      }
    }
    if (shown) measure()
  }, [rootKey, shown, view, measure])

  useEffect(() => {
    const scroller = view.current
    const wrap = treeWrap.current
    if (!scroller) return

    let lastTop = scroller.scrollTop
    let lastLeft = scroller.scrollLeft

    const scrollSmooth = (left: number) => {
      scroller.scrollTo?.({ left, behavior: isStill() ? 'auto' : 'smooth' })
    }

    const onScroll = () => {
      const top = scroller.scrollTop
      const left = scroller.scrollLeft
      const vMoved = Math.abs(top - lastTop) > 1
      const hMoved = Math.abs(left - lastLeft) > 1
      lastTop = top
      lastLeft = left
      measure()

      // Manual horizontal panning cancels any pending vertical auto-return.
      if (hMoved) {
        window.clearTimeout(settle.current)
        settle.current = undefined
        return
      }
      if (!vMoved || left <= EDGE) return
      window.clearTimeout(settle.current)
      settle.current = window.setTimeout(() => {
        settle.current = undefined
        const current = view.current
        if (!current || current.scrollLeft <= EDGE) return
        const visMax = visibleTreeWidth(current, treeWrap.current)
        const vw = current.clientWidth
        if (visMax <= vw + EDGE) {
          scrollSmooth(0)
        } else if (current.scrollLeft > visMax - vw + 12) {
          scrollSmooth(Math.max(0, visMax - vw))
        }
      }, SETTLE_MS)
    }

    const onWheel = (event: WheelEvent) => {
      if (!event.shiftKey || event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
      const before = scroller.scrollLeft
      scroller.scrollLeft += event.deltaY
      if (scroller.scrollLeft !== before) event.preventDefault()
    }

    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    if (wrap) observer.observe(wrap)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    scroller.addEventListener('wheel', onWheel, { passive: false })

    return () => {
      window.clearTimeout(settle.current)
      observer.disconnect()
      scroller.removeEventListener('scroll', onScroll)
      scroller.removeEventListener('wheel', onWheel)
    }
  }, [view, treeWrap, shown, measure])

  const panToRow = useStableCallback((row: HTMLElement | null | undefined) => {
    const scroller = view.current
    if (!scroller || !row) return
    const vw = scroller.clientWidth
    if (!vw) return
    const maxSl = Math.max(0, scroller.scrollWidth - vw)
    const behavior: ScrollBehavior = isStill() ? 'auto' : 'smooth'
    if (maxSl <= EDGE) {
      if (scroller.scrollLeft > 0) scroller.scrollTo?.({ left: 0, behavior })
      return
    }
    const contentEnd = rowIntrinsicWidth(row)
    if (contentEnd <= vw - 4) {
      if (scroller.scrollLeft > EDGE) scroller.scrollTo?.({ left: 0, behavior })
      return
    }
    const indent = parseFloat(getComputedStyle(row).paddingInlineStart) || 0
    const ideal = Math.min(maxSl, Math.max(0, indent - 18))
    const sl = scroller.scrollLeft
    // Pan if the row's start is clipped on the left, or its label starts too close to the right edge.
    const clippedLeft = indent < sl + 8
    const crampedRight = indent + 40 > sl + vw - Math.min(110, vw * 0.45)
    if (clippedLeft || crampedRight) {
      scroller.scrollTo?.({ left: ideal, behavior })
    }
  })

  const nudge = useStableCallback((direction: -1 | 1) => {
    const scroller = view.current
    if (!scroller) return
    const step = Math.max(80, Math.round(scroller.clientWidth * 0.65))
    scroller.scrollBy?.({ left: direction * step, behavior: isStill() ? 'auto' : 'smooth' })
  })

  return { panToRow, nudge, measure }
}
