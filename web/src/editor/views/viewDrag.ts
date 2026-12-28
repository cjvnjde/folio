import { useLayoutEffect, useRef, useState } from 'react'
import {
  defaultDropAnimationSideEffects,
  getClientRect,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DndContextProps,
  type DropAnimation,
  type MeasuringConfiguration,
  type Modifier,
} from '@dnd-kit/core'
import { CSS, getEventCoordinates } from '@dnd-kit/utilities'
import { isStill, timing } from '../../ui/motion'
import { makeRoom } from '../parts/glide'
import type { ViewRow } from './views'

// What the layouts with something to drag have in common.

/** A mouse drags at once. A finger holds first, because it scrolls otherwise. */
const useViewSensors = () =>
  useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }),
  )

/** How far around a column it still counts, so that there is nothing between two of them. */
const AROUND = 4

/**
 * Finds the column or day under the pointer. The library only measures them when a drag
 * starts, but they move when one of them grows.
 */
const areaIn =
  (grid: { current: HTMLElement | null }): CollisionDetection =>
  ({ active, pointerCoordinates: at, droppableContainers }) => {
    if (isColumn(active.data.current)) return at && grid.current ? placeAt(grid.current, at.x) : []
    const isAt = (element: HTMLElement | null) => {
      if (!at || !element) return false
      const { left, right, top, bottom } = element.getBoundingClientRect()
      return at.x >= left - AROUND && at.x < right + AROUND && at.y >= top - AROUND && at.y < bottom + AROUND
    }
    // A column can also be scrolled out of the board.
    if (!isAt(grid.current)) return []
    const found = droppableContainers.find(({ node }) => isAt(node.current))
    return found ? [{ id: found.id }] : []
  }

const isColumn = (data?: object) => !!data && 'column' in data

/**
 * The place of a column at a point, counted from the left. All are as wide, so it is the same
 * whichever one is there now, and nothing swaps back and forth. How high the pointer is doesn't
 * matter: the names are at the edge of the board, where a hand slips out of it.
 */
function placeAt(grid: HTMLElement, x: number) {
  const columns = [...grid.children] as HTMLElement[]
  const start = grid.getBoundingClientRect().left - grid.scrollLeft - AROUND
  // Unlike its rectangle, this is where a column is once it has made room.
  const left = columns.map(({ offsetLeft }) => start + offsetLeft - columns[0].offsetLeft)
  const place = Math.max(
    0,
    left.findLastIndex((one) => one <= x),
  )
  return [{ id: `place ${place}`, data: { place } }]
}

/**
 * Where a card or a column is. A card that is scrolled out of the board counts as being at its
 * edge, because the library would scroll to it otherwise. Of a column, it is the part that shows.
 */
const partsIn = (grid: { current: HTMLElement | null }): MeasuringConfiguration => ({
  draggable: {
    measure(card) {
      const rect = getClientRect(card, { ignoreTransform: true })
      if (!grid.current?.contains(card)) return rect
      const area = grid.current.getBoundingClientRect()
      if (card.parentElement === grid.current) {
        const [top, bottom] = [Math.max(rect.top, area.top), Math.min(rect.bottom, area.bottom)]
        return { ...rect, top, bottom, height: bottom - top }
      }
      const [first, last] = [Math.max(area.top, 0), Math.min(area.bottom, innerHeight)]
      if (rect.bottom > first && rect.top < last) return rect
      const top = rect.top < last ? first : last - rect.height
      return { ...rect, top, bottom: top + rect.height }
    },
  },
})

interface Carrying {
  /** What the drag library calls it. */
  id: string
  /** The rows of the view when it was let go. It stays there until its note has changed. */
  rows?: ViewRow[]
}
/** A row on its way to another column or day. */
export interface Carried extends Carrying {
  row: ViewRow
  from: string
  /** Where it would go, or where it was let go. */
  to: string
}
/** A column on its way to another place in its board. */
export interface CarriedColumn extends Carrying {
  /** The value that its cards have. */
  column: string
  /** Where it would go, or where it was let go, counted from the left. */
  place: number
  /** How far the board was scrolled down when it was lifted. */
  scrolled: number
}

/** Gives the focus to a view, so that the keys to undo what was dropped in it get there. */
function takeKeys(view: HTMLElement) {
  view.tabIndex = -1
  view.focus({ preventScroll: true })
  // A click between the cards leaves the focus where it is.
  view.addEventListener('blur', () => view.removeAttribute('tabindex'), { once: true })
}

/**
 * What is dragged is already shown in the place where it would go, and the others make room
 * for it there. `grid` has the columns or days, and `context` is for the drag library.
 */
export function useCarried<One extends Carrying = Carried>(rows: ViewRow[]) {
  const grid = useRef<HTMLDivElement>(null)
  const [carried, setCarried] = useState<One>()
  const settle = useRef<ReturnType<typeof makeRoom>>(undefined)
  const sensors = useViewSensors()
  const [context] = useState((): DndContextProps => ({
    collisionDetection: areaIn(grid),
    measuring: partsIn(grid),
    // The texts for screen readers would be a part of the note otherwise.
    accessibility: { container: document.body },
  }))
  const now = carried?.rows && carried.rows !== rows ? undefined : carried
  useLayoutEffect(() => {
    settle.current?.(!!carried && !carried.rows)
    settle.current = undefined
  }, [carried])
  function carry(next?: One) {
    // The library also ends a drag after the view is gone.
    if (grid.current) settle.current ??= makeRoom(grid.current)
    // The order of the columns is a change of this note, which takes the keys itself.
    const view = next?.rows && !isColumn(next) && grid.current?.closest<HTMLElement>('.view-box')
    if (view) takeKeys(view)
    setCarried(next)
  }
  return { grid, carried: now, dragging: !!now && !now.rows, carry, context: { ...context, sensors } }
}

// A day that has no room for a name only has a mark for it, or a number.
const isCard = (node: HTMLElement) => 'glide' in node.dataset
const isPlaced = (node: HTMLElement) => isCard(node) || node.matches('.view-column')

/** Lets what was dragged fly to its place, which stays empty until it is there. */
export const landing = (): DropAnimation | null =>
  isStill()
    ? null
    : {
        ...timing,
        keyframes({ active: { node, rect }, transform: { initial, final } }) {
          // It fades where no card is seen, also because that is scrolled out of the board.
          const seen =
            isPlaced(node) && (!isCard(node) || Math.abs(node.getBoundingClientRect().top - rect.top) < 1)
          return [
            { opacity: 1, transform: CSS.Transform.toString(initial) },
            { opacity: seen ? 1 : 0, transform: CSS.Transform.toString(final) },
          ]
        },
        sideEffects: (parts) =>
          defaultDropAnimationSideEffects({
            className: { dragOverlay: 'is-landing' },
            styles: isPlaced(parts.active.node) ? { active: { opacity: '0' } } : {},
          })(parts),
      }

/** Puts what is dragged above the pointer, where it hides nothing that it could be dropped on. */
export const abovePointer: Modifier = ({ activatorEvent, draggingNodeRect, transform }) => {
  const at = activatorEvent && getEventCoordinates(activatorEvent)
  if (!at || !draggingNodeRect) return transform
  const { left, top } = draggingNodeRect
  return { ...transform, x: transform.x + at.x - left - 20, y: transform.y + at.y - top - 44 }
}

/** At the edge, a board scrolls slowly enough to see which column comes. */
export const slowly = { acceleration: 4, threshold: { x: 0.12, y: 0.12 } }
/** The name of a column is always near the upper edge, so this never scrolls up or down. */
export const sideways = { ...slowly, threshold: { x: 0.12, y: -Infinity } }
