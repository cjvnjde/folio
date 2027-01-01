import { useEffect, useEffectEvent, useState, type ReactNode, type RefObject } from 'react'
import { useTouch } from '../../ui/typing'
import type { FullView } from '../parts/fullView'

/**
 * Follows what is selected in a part of the page, once the mouse lets go of it. `ask` takes it
 * to the assistant. Other `content` can have taken it from the page.
 */
export function usePicked<T>(
  page: FullView,
  area: RefObject<HTMLElement | null>,
  read: (selection: Selection) => T | undefined,
  ask?: (what: T) => void,
  content?: unknown,
) {
  const [picked, setPicked] = useState<{ rect: DOMRect; what: T }>()
  const measure = useEffectEvent(() => {
    const selection = getSelection()
    const host = area.current
    const isIn = (node?: Node | null) => !!node && !!host?.contains(node)
    if (
      !selection?.rangeCount ||
      selection.isCollapsed ||
      !isIn(selection.anchorNode) ||
      !isIn(selection.focusNode)
    )
      return setPicked(undefined)
    const what = read(selection)
    const rect = selection.getRangeAt(0).getBoundingClientRect()
    setPicked(what && { rect, what })
  })
  useEffect(() => {
    const ended = new AbortController()
    const { signal } = ended
    let pressed = false
    let frame = 0
    const later = () => {
      cancelAnimationFrame(frame)
      if (!pressed) frame = requestAnimationFrame(measure)
    }
    const release = () => {
      pressed = false
      later()
    }
    page.element.addEventListener(
      'pointerdown',
      ({ target, pointerType }) => {
        if ((target as Element).closest('.full-picked') || pointerType === 'touch') return
        pressed = true
        setPicked(undefined)
      },
      { signal },
    )
    document.addEventListener('pointerup', release, { signal })
    document.addEventListener('pointercancel', release, { signal })
    document.addEventListener('selectionchange', later, { signal })
    // It stays beside the words.
    page.element.addEventListener('scroll', later, { capture: true, passive: true, signal })
    return () => {
      ended.abort()
      cancelAnimationFrame(frame)
    }
  }, [page])
  useEffect(() => measure(), [content])
  const quote = useEffectEvent(() => {
    if (!picked || !ask) return false
    ask(picked.what)
    return true
  })
  useEffect(() => {
    page.quote = () => quote()
  }, [page])
  return picked
}

/** Where the toolbar goes. A new place of the words also asks where the page is now. */
function above(page: HTMLElement, rect: DOMRect) {
  const bounds = page.getBoundingClientRect()
  const top = rect.top - bounds.top
  const floor = parseFloat(page.style.getPropertyValue('--bar')) + 8
  return {
    top: `clamp(${floor}px, ${top - 48 >= floor ? top - 48 : rect.bottom - bounds.top + 8}px, 100% - var(--bottom-space) - 44px)`,
    left: `clamp(100px, ${rect.left - bounds.left + rect.width / 2}px, 100% - 100px)`,
  }
}

/** What can be done with the selected words, in a small toolbar above them. */
export function SelectionTools({
  page,
  rect,
  label = 'Selected words',
  children,
}: {
  page: FullView
  rect: DOMRect
  label?: string
  children: ReactNode
}) {
  // A touch screen has its own menu beside the words.
  const docked = useTouch()
  return (
    <div
      role="group"
      aria-label={label}
      className={'full-picked' + (docked ? ' is-docked' : '')}
      // The words stay selected.
      onMouseDown={(event) => event.preventDefault()}
      style={docked ? undefined : above(page.element, rect)}
    >
      {children}
    </div>
  )
}
