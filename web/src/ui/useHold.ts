import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react'
import { useStableCallback } from './useStableCallback'

// About as long as phones wait for a long press of their own.
const HOLD = 500
// A finger is never quite still.
const STILL = 10

/**
 * Props for a box whose parts do something else when they are held. A swipe still scrolls,
 * and letting go afterwards is no click.
 */
export function useHold(held: (target: Element) => void) {
  const press = useRef<{ target: Element; x: number; y: number; timer: number } | null>(null)
  const done = useRef(false)
  const end = () => {
    clearTimeout(press.current?.timer)
    press.current = null
  }
  const hold = useStableCallback(() => {
    const target = press.current?.target
    end()
    if (!target) return
    done.current = true
    held(target)
  })
  useEffect(() => end, [])
  return {
    onPointerDown({ button, target, clientX: x, clientY: y }: PointerEvent) {
      // Not by `isPrimary`: iPhones can miss that a finger was lifted, and take the next
      // one for the second.
      const second = !!press.current
      end()
      done.current = false
      if (second || button) return
      press.current = { target: target as Element, x, y, timer: window.setTimeout(hold, HOLD) }
    },
    onPointerMove({ clientX, clientY }: PointerEvent) {
      const start = press.current
      if (start && Math.hypot(clientX - start.x, clientY - start.y) > STILL) end()
    },
    onPointerUp: end,
    // The browser takes over, to scroll.
    onPointerCancel: end,
    // How Android says that something is held. Safari doesn't.
    onContextMenu(event: MouseEvent) {
      event.preventDefault()
      hold()
    },
    onClickCapture(event: MouseEvent) {
      end()
      if (!done.current) return
      done.current = false
      event.preventDefault()
      event.stopPropagation()
    },
  }
}
