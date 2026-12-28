import { useRef, type Ref } from 'react'

interface Props {
  ref?: Ref<HTMLDivElement>
  /** What gets another size. */
  label: string
  /** The edge that has the handle. The opposite one stays where it is. */
  edge: 'left' | 'right' | 'top'
  size: number
  min: number
  max: number
  /** The size at the moment, and the most that there is room for. */
  measure: (handle: HTMLElement) => { size: number; room: number }
  /** Shows the size under the pointer, and nothing once it is let go. */
  drag: (size?: number) => void
  /** Keeps a size, or goes back to the default. */
  save: (size?: number) => void
}

/**
 * A handle on an edge. Dragging it or the arrow keys change the size. A double-click or Enter
 * restores the default.
 */
export function ResizeHandle({ ref, label, edge, size, min, max, measure, drag, save }: Props) {
  const held = useRef<{ at: number; size: number; room: number }>(undefined)
  const dragged = useRef<number>(undefined)
  const upright = edge !== 'top'
  // Which way the edge moves to make it larger.
  const grow = edge === 'right' ? 1 : -1
  const clamp = (value: number, room: number) =>
    Math.round(Math.max(min, Math.min(max, Math.max(min, room), value)))
  return (
    <div
      ref={ref}
      className={`resize resize-${edge}`}
      role="separator"
      aria-label={`Resize ${label}`}
      aria-orientation={upright ? 'vertical' : 'horizontal'}
      title={`Resize ${label} · Double-click to reset`}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onKeyDown={(event) => {
        if (event.key === 'Enter') return save()
        const step = (upright ? ['ArrowLeft', '', 'ArrowRight'] : ['ArrowUp', '', 'ArrowDown']).indexOf(
          event.key,
        )
        if (step < 0) return
        event.preventDefault()
        const now = measure(event.currentTarget)
        save(clamp(now.size + (step - 1) * 12 * grow, now.room))
      }}
      onDoubleClick={() => save()}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        held.current = {
          at: upright ? event.clientX : event.clientY,
          ...measure(event.currentTarget),
        }
        dragged.current = undefined
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!held.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
        const { at, size, room } = held.current
        const moved = (upright ? event.clientX : event.clientY) - at
        // A press alone changes nothing.
        if (!moved && dragged.current === undefined) return
        dragged.current = clamp(size + moved * grow, room)
        drag(dragged.current)
      }}
      onPointerUp={() => {
        if (dragged.current !== undefined) save(dragged.current)
        dragged.current = undefined
      }}
      onLostPointerCapture={() => {
        held.current = undefined
        drag()
      }}
    />
  )
}
