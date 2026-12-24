import { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent, Ref } from 'react'
import { flushSync } from 'react-dom'
import { defaultAnnouncements, useDraggable } from '@dnd-kit/core'
import type { Collision, DndContextProps, Over } from '@dnd-kit/core'

/** Begins to drag a row, once the pointer that presses it has moved far enough. */
export type PressRow = (id: string, event: PointerEvent<HTMLElement>) => void

/**
 * The one row that the drag library knows. With all of them, it would write each into a list
 * of its own and draw all rows again for every folder that the pointer comes over.
 */
export function PressedRow({ ref }: { ref: Ref<PressRow> }) {
  const [id, setId] = useState('')
  const { listeners, setNodeRef } = useDraggable({ id })
  const latest = useRef(listeners)
  useLayoutEffect(() => {
    latest.current = listeners
  })
  useImperativeHandle(
    ref,
    () => (id, event) => {
      // A second finger or button must not take the place of the row that is dragged.
      if (!event.isPrimary || event.button !== 0) return
      flushSync(() => setId(id))
      setNodeRef(event.currentTarget)
      latest.current?.onPointerDown(event)
    },
    [setNodeRef],
  )
  return null
}

/** Tells the drag which row the pointer is over, which the library does not know. */
export function useRowTargets(context: DndContextProps, isRow: (id: string) => boolean): DndContextProps {
  const under = useRef<Over>(null)
  const find = (over: Over | null, collisions: Collision[] | null) => {
    const hit = collisions?.[0]
    return over ?? (hit && isRow(String(hit.id)) ? ({ id: hit.id } as Over) : null)
  }
  const [announcements] = useState(() => ({
    ...defaultAnnouncements,
    onDragOver: ({ active }: { active: Parameters<typeof defaultAnnouncements.onDragOver>[0]['active'] }) =>
      defaultAnnouncements.onDragOver({ active, over: under.current }),
    onDragEnd: ({ active }: { active: Parameters<typeof defaultAnnouncements.onDragEnd>[0]['active'] }) =>
      defaultAnnouncements.onDragEnd({ active, over: under.current }),
  }))
  return {
    ...context,
    accessibility: { announcements },
    onDragOver(event) {
      under.current = find(event.over, event.collisions)
      context.onDragOver?.({ ...event, over: under.current })
    },
  }
}
