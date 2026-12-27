import { useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { moved, resized, type Box, type Point, type Size } from './crop'
import './cropFrame.css'

const handles: [Point, string][] = [
  [{ x: 0, y: 0 }, 'nwse'],
  [{ x: 0.5, y: 0 }, 'ns'],
  [{ x: 1, y: 0 }, 'nesw'],
  [{ x: 0, y: 0.5 }, 'ew'],
  [{ x: 1, y: 0.5 }, 'ew'],
  [{ x: 0, y: 1 }, 'nesw'],
  [{ x: 0.5, y: 1 }, 'ns'],
  [{ x: 1, y: 1 }, 'nwse'],
]
const arrows: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
}
const corner = { x: 1, y: 1 }

/**
 * The frame around the part of a picture that is kept. It lies over all of the picture and
 * fills the element that it is in.
 */
export function CropFrame({
  area,
  box,
  ratio,
  change,
  keep,
}: {
  /** The size of the picture. */
  area: Size
  box: Box
  /** Width to height, if the frame has to keep that. */
  ratio?: number
  /** Shows another box while it is dragged. */
  change: (box: Box) => void
  /** Takes the last one that was shown. */
  keep: () => void
}) {
  const layer = useRef<HTMLDivElement>(null)
  const drag = useRef<{ at: Point; box: Box; handle?: Point }>(undefined)
  // How many pixels of the picture one on the screen is.
  const scale = () => area.width / layer.current!.getBoundingClientRect().width
  const least = () => Math.min(28 * scale(), area.width, area.height)

  function press(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
    const { handle } = (event.target as HTMLElement).dataset
    drag.current = {
      at: { x: event.clientX, y: event.clientY },
      box,
      handle: handle ? handles[+handle][0] : undefined,
    }
  }
  function move(event: PointerEvent) {
    const from = drag.current
    if (!from) return
    const by = { x: (event.clientX - from.at.x) * scale(), y: (event.clientY - from.at.y) * scale() }
    change(from.handle ? resized(from.box, from.handle, by, area, least(), ratio) : moved(from.box, by, area))
  }
  function release() {
    if (!drag.current) return
    drag.current = undefined
    keep()
  }
  // The arrow keys move the frame, and change its size with Shift.
  function keys(event: KeyboardEvent) {
    const arrow = arrows[event.key]
    if (!arrow || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    event.stopPropagation()
    const step = 8 * scale()
    const by = { x: arrow.x * step, y: arrow.y * step }
    change(event.shiftKey ? resized(box, corner, by, area, least(), ratio) : moved(box, by, area))
    keep()
  }
  const place = {
    left: (box.x / area.width) * 100 + '%',
    top: (box.y / area.height) * 100 + '%',
    width: (box.width / area.width) * 100 + '%',
    height: (box.height / area.height) * 100 + '%',
  }
  return (
    <div className="crop-layer" ref={layer}>
      <div className="crop-dim">
        <div style={place} />
      </div>
      <div
        className="crop-frame"
        style={place}
        tabIndex={0}
        role="group"
        aria-label="Part to keep"
        onPointerDown={press}
        onPointerMove={move}
        onPointerUp={release}
        onPointerCancel={release}
        onKeyDown={keys}
      >
        {handles.map(([{ x, y }, cursor], index) => (
          <span
            key={index}
            data-handle={index}
            style={{ left: x * 100 + '%', top: y * 100 + '%', cursor: cursor + '-resize' }}
          />
        ))}
      </div>
    </div>
  )
}
