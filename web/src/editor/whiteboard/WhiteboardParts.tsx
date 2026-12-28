import { useSyncExternalStore } from 'react'
import { getCommonBounds } from '@excalidraw/element'
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types'
import { partKey } from '../../markdown/passages'
import { usePartMarks } from '../parts/partMarks'
import { outline } from './whiteboardOutline'
import '../parts/partMarks.css'

// The shapes that the chat points at. A part of a canvas has their IDs for its place.

// As many as fit into the place of a part.
const most = 80

/** The shapes that are picked, as a part for the chat. */
export function pickedShapes(api: ExcalidrawImperativeAPI) {
  const picked = new Set(Object.keys(api.getAppState().selectedElementIds))
  const shapes = outline(api.getSceneElements(), undefined, picked).slice(0, most)
  if (!shapes.length) return
  const quote = shapes.flatMap(({ text }) => text || []).join('\n')
  return { quote, place: shapes.map(({ id }) => id).join(', ') }
}

const elementsAt = (api: ExcalidrawImperativeAPI, place = '') => {
  const ids = new Set(place.split(', '))
  return api.getSceneElements().filter(({ id }) => ids.has(id))
}

/** Selects shapes and moves them into view, once they are there. Gives a way to stop that. */
export function showShapes(api: ExcalidrawImperativeAPI, place: string) {
  function show() {
    const elements = elementsAt(api, place)
    if (!elements.length || api.getAppState().isLoading) return
    stop()
    const selectedElementIds = Object.fromEntries(elements.map(({ id }) => [id, true as const]))
    api.updateScene({ appState: { selectedElementIds } })
    api.setViewport({ target: elements, fit: 'scale-down', animation: true })
  }
  const stop = api.onChange(show)
  show()
  return stop
}

const space = 8

/** Marks those of the unsent message, and thinner those of the last one. They move with the canvas. */
export function WhiteboardParts({ api, file }: { api: ExcalidrawImperativeAPI; file: string }) {
  const { parts, onPage: lit } = usePartMarks()
  const own = parts.filter((part) => part.file === file && part.place)
  const boxes = useSyncExternalStore(
    (changed) => api.onChange(changed),
    () =>
      JSON.stringify(
        own.map(({ place }) => {
          const elements = elementsAt(api, place)
          return elements.length ? getCommonBounds(elements) : null
        }),
      ),
  )
  return (JSON.parse(boxes) as (ReturnType<typeof getCommonBounds> | null)[]).map((box, index) => {
    const part = own[index]
    if (!box || !part) return null
    const key = partKey(part)
    const [left, top, right, bottom] = box
    const names = ['part-box is-frame', part.sent && 'is-sent', lit === key && 'is-lit']
    const at = (axis: string, start: number) =>
      `calc(var(--${axis}, 0px) + ${start}px * var(--zoom, 1) - ${space}px)`
    const long = (length: number) => `calc(${length}px * var(--zoom, 1) + ${2 * space}px)`
    return (
      <span
        key={key}
        className={names.filter(Boolean).join(' ')}
        data-part={key}
        style={{
          left: at('x', left),
          top: at('y', top),
          width: long(right - left),
          height: long(bottom - top),
        }}
      >
        <span className="part-number">{part.id}</span>
      </span>
    )
  })
}
