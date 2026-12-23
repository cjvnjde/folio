import { useLayoutEffect, useRef, useState } from 'react'

// A handle on a panel's edge. Dragging or the arrow keys change the width,
// which a CSS variable on the workspace applies. A double-click or Enter
// restores the default. The note keeps at least 360px.
export function PanelResize({
  label,
  edge,
  width,
  fallback,
  min,
  max,
  variable,
  save,
}: {
  label: string
  // The edge of the panel that holds the handle.
  edge: 'left' | 'right'
  width?: number
  fallback: number
  min: number
  max: number
  variable: string
  save: (width?: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [drag, setDrag] = useState<number>()
  const room = useRef(Infinity),
    anchor = useRef(0)
  const size = Math.max(min, Math.min(max, Math.round(drag ?? width ?? fallback)))
  const clamp = (n: number) => Math.max(min, Math.min(max, room.current, Math.round(n)))
  useLayoutEffect(() => {
    const host = ref.current!.closest<HTMLElement>('.workspace')!
    host.style.setProperty(variable, size + 'px')
    return () => void host.style.removeProperty(variable)
  }, [variable, size])
  function measure() {
    const panel = ref.current!.parentElement!.getBoundingClientRect()
    const page = document.querySelector('.page')?.getBoundingClientRect().width ?? Infinity
    room.current = Math.max(min, panel.width + page - 360)
    anchor.current = edge === 'left' ? panel.right : panel.left
  }
  // Which way ArrowRight moves the edge: wider for a handle on the right.
  const grow = edge === 'right' ? 1 : -1
  return (
    <div
      ref={ref}
      className={`resize resize-${edge}`}
      role="separator"
      aria-label={`Resize ${label}`}
      aria-orientation="vertical"
      title={`Resize ${label} · Double-click to reset`}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onKeyDown={(event) => {
        if (event.key === 'Enter') save()
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          measure()
          save(clamp(size + (event.key === 'ArrowRight' ? 12 : -12) * grow))
        }
      }}
      onDoubleClick={() => save()}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        event.preventDefault()
        measure()
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        setDrag(clamp(edge === 'left' ? anchor.current - event.clientX : event.clientX - anchor.current))
      }}
      onPointerUp={() => {
        if (drag !== undefined) save(drag)
      }}
      onLostPointerCapture={() => setDrag(undefined)}
    />
  )
}
