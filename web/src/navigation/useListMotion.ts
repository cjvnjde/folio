import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import { isStill, timing } from '../ui/motion'

/**
 * Lets the rows of a short list slide to their new places, and new ones fade in. The box around
 * the list grows or shrinks with it, so that what is below follows.
 */
export function useListMotion({
  box,
  list,
  open,
  ready,
  dropped,
}: {
  box: RefObject<HTMLElement | null>
  /** The rows in their panel. They have an ID as `data-row`. */
  list: RefObject<HTMLElement | null>
  /** The list folds with a motion of its own. */
  open: boolean
  /** Before that, the app starts, and all is new. */
  ready: boolean
  /** The rows were dragged to where they are now. */
  dropped: RefObject<boolean>
}) {
  const last = useRef({ open, ready: false, height: 0, places: new Map<string, number>() })
  const growing = useRef<Animation>(undefined)

  function measure() {
    const { current: rows } = list
    // The content and not the box, which can be on its way to another height. Its rows fold with a
    // motion of their own: this is how high it is after that.
    const content = (box.current!.firstElementChild as HTMLElement | null)?.offsetHeight ?? 0
    const folding = rows ? (last.current.open ? rows.offsetHeight : 0) - rows.parentElement!.offsetHeight : 0
    const all = [...(rows?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
    return {
      height: content + folding,
      places: new Map(all.map((row) => [row.dataset.row!, row.offsetTop - rows!.offsetTop])),
      all,
    }
  }

  useLayoutEffect(() => {
    const before = last.current
    last.current = { ...before, open, ready }
    const { height, places, all } = measure()
    last.current = { open, ready, height, places }
    const wasDropped = dropped.current
    dropped.current = false
    if (!before.ready || before.open !== open || isStill()) {
      growing.current?.cancel()
      growing.current = undefined
      return
    }
    if (!wasDropped)
      for (const row of all) {
        const from = before.places.get(row.dataset.row!)
        const to = places.get(row.dataset.row!)!
        if (from === undefined) row.animate({ opacity: [0, 1] }, timing)
        // On top of what is left of the way that it is still on.
        else if (from !== to)
          row.animate({ translate: [`0 ${from - to}px`, '0 0'] }, { ...timing, composite: 'add' })
      }
    if (before.height === height) return
    const shown = growing.current ? box.current!.offsetHeight : before.height
    growing.current?.cancel()
    const animation = box.current!.animate(
      { height: [`${shown}px`, `${height}px`], overflow: ['clip', 'clip'] },
      timing,
    )
    growing.current = animation
    animation.onfinish = () => {
      if (growing.current === animation) growing.current = undefined
    }
  })

  // The sidebar shows the chats instead at times, and the list has no height then.
  const remeasure = useEffectEvent(() => {
    if (growing.current || !box.current?.offsetParent) return
    const { height, places } = measure()
    last.current = { ...last.current, height, places }
  })
  useEffect(() => {
    const observer = new ResizeObserver(remeasure)
    observer.observe(box.current!)
    return () => observer.disconnect()
  }, [box])
}
