import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { GripVertical } from 'lucide-react'
import { pointerDrag } from './pointerDrag'

/** The list with one of its items in another place. */
export function moved<T>(items: T[], from: number, to: number) {
  const result = [...items]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}

interface Ordered {
  key: string
  name: string
  /** Shown behind the name. */
  detail?: ReactNode
  button: ReactNode
}

/** Names in an order that the pointer and the arrow keys change. */
export function OrderedList({
  label,
  items,
  move,
}: {
  label: string
  items: Ordered[]
  move: (from: number, to: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  // Where the item that is being dragged comes from, and where it would go.
  const [drag, setDrag] = useState<{ from: number; to: number }>()
  const dropped = useRef<{ key: string; to: number }>(undefined)
  const order = drag ? moved([...items.keys()], drag.from, drag.to) : [...items.keys()]

  function drop(from: number, to: number) {
    if (from === to || to < 0 || to >= items.length) return
    dropped.current = { key: items[from].key, to }
    move(from, to)
  }
  // The item that was moved keeps the focus.
  useLayoutEffect(() => {
    const { key, to } = dropped.current ?? {}
    if (to === undefined || items[to]?.key !== key) return
    dropped.current = undefined
    list.current!.querySelectorAll<HTMLElement>('.view-grip')[to]?.focus()
  }, [items])

  function grab(event: PointerEvent<HTMLElement>, from: number) {
    if (event.button) return
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    let to = from
    pointerDrag(event.currentTarget, event.nativeEvent, {
      move(_dx, _dy, { clientY }) {
        const { top, height } = list.current!.getBoundingClientRect()
        const place = Math.floor(((clientY - top) / height) * items.length)
        const next = Math.max(0, Math.min(place, items.length - 1))
        if (next === to) return
        to = next
        setDrag({ from, to })
      },
      end(complete) {
        setDrag(undefined)
        if (complete) drop(from, to)
      },
    })
  }
  return (
    <div ref={list} role="group" aria-label={label} className="view-columns">
      {items.map(({ key, name, detail, button }, i) => (
        <div
          key={key}
          className={drag?.from === i ? 'view-pair is-dragged' : 'view-pair'}
          style={{ order: order.indexOf(i) }}
        >
          <button
            type="button"
            className="view-grip"
            title="Drag, or use the arrow keys"
            aria-label={`Move ${name}`}
            onPointerDown={(event) => grab(event, i)}
            onKeyDown={(event) => {
              const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
              if (!by) return
              event.preventDefault()
              drop(i, i + by)
            }}
          >
            <GripVertical />
          </button>
          <span>{name}</span>
          {detail !== undefined && <small>{detail}</small>}
          {button}
        </div>
      ))}
    </div>
  )
}
