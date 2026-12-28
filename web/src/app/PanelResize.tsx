import { useLayoutEffect, useRef, useState } from 'react'
import { ResizeHandle } from '../ui/ResizeHandle'

// The handle on a panel's edge. A CSS variable on the workspace applies the width.
// The note keeps at least 360px.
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
  const [dragged, drag] = useState<number>()
  const size = Math.max(min, Math.min(max, Math.round(dragged ?? width ?? fallback)))
  useLayoutEffect(() => {
    const host = ref.current!.closest<HTMLElement>('.workspace')!
    host.style.setProperty(variable, size + 'px')
    return () => void host.style.removeProperty(variable)
  }, [variable, size])
  function measure(handle: HTMLElement) {
    const panel = handle.parentElement!.getBoundingClientRect()
    const page = document.querySelector('.page')?.getBoundingClientRect().width ?? Infinity
    return { size: panel.width, room: panel.width + page - 360 }
  }
  return <ResizeHandle {...{ ref, label, edge, size, min, max, measure, drag, save }} />
}
