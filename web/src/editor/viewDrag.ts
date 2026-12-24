import {
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from '@dnd-kit/core'
import { getEventCoordinates } from '@dnd-kit/utilities'

// What the layouts with cards to drag have in common.

/** A mouse drags a card at once. A finger holds it first, because it scrolls otherwise. */
export const useCardSensors = () =>
  useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  )

/** Where a card was when it was let go. */
export function droppedAt({ active }: DragEndEvent) {
  const { left, top, width, height } = active.rect.current.translated ?? {}
  return left === undefined ? undefined : new DOMRect(left, top, width, height)
}

/** Puts what is dragged above the pointer, where it hides nothing that it could be dropped on. */
export const abovePointer: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  const at = activatorEvent && getEventCoordinates(activatorEvent)
  if (!at || !draggingNodeRect) return transform
  const { left, top } = draggingNodeRect
  return { ...transform, x: transform.x + at.x - left - 20, y: transform.y + at.y - top - 44 }
}

// The texts for screen readers would be a part of the note otherwise.
export const outsideOfTheNote = () => ({ container: document.body })

/** At the edge, a board scrolls slowly enough to see which column comes. */
export const slowly = { acceleration: 4, threshold: { x: 0.12, y: 0.12 } }
