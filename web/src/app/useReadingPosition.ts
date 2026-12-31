import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { Place } from '../editor/readingPosition'
import type { EditorRef } from '../editor/types'
import { actsSoFar, isAway } from '../lib/ownerActs'
import { keepState, readState, watchState } from '../sync/appState'

/** A heading, block or comment by name, or an offset in the text. */
export type Jump = string | number

/** Where to go in a note that is about to open. */
interface Arrival {
  jump?: Jump
  // Selects up to here from an offset.
  to?: number
  // Opens Find in the note, pre-filled with this query (empty for blank).
  find?: string
  // Puts the caret into the note.
  focus?: boolean
  // It was just created, and starts with what there is to fill in.
  created?: boolean
}

const under = 'scroll:'
function readPlace(id: string) {
  const place = readState(under + id) as Place | undefined
  if (Number.isFinite(place?.at) && Number.isFinite(place?.gap)) return place
}

const top: Place = { at: 0, gap: 0 }

// Once the reader rests, the place is kept, so it is there on a device that is taken up next.
const resting = 500
// A note opens with the text that this device has. What was written on another one comes soon.
const arriving = 5000

/** Opens each note where a link leads to, or else where it was left on any device. */
export function useReadingPosition({
  id,
  text,
  editor,
  jumpTo,
}: {
  // The open note.
  id?: string
  text?: string
  editor: EditorRef
  jumpTo: (target: Jump, to?: number) => void
}) {
  const next = useRef<Arrival>({})
  // Where the reader went in the open note, until that is kept. Nothing is its top.
  const read = useRef<{ place?: Place }>(undefined)
  const rest = useRef<number>(undefined)
  // The page moves by itself while it goes to a place. That is no choice of the reader.
  const taken = useRef<{ place: Place; acts: number; time: number }>(undefined)
  const isTaken = () => taken.current?.acts === actsSoFar()
  const take = (place: Place) => {
    taken.current = { place, acts: actsSoFar(), time: Date.now() }
  }
  // The notes that were read on another device since this page had them open.
  const newer = useRef(new Set<string>())
  const arrive = useEffectEvent((id: string, { jump, to, find, focus, created }: Arrival) => {
    const isNewer = newer.current.delete(id)
    if (jump !== undefined) {
      jumpTo(jump, to)
      if (find !== undefined) editor.current?.find(find)
      return
    }
    const place = readPlace(id) ?? (isNewer ? top : undefined)
    if (place) {
      take(place)
      if (isNewer) editor.current?.showPlace(place)
      else editor.current?.restorePlace(place)
    }
    if (find !== undefined) editor.current?.find(find)
    else if (focus && !(created && editor.current?.focusBlank())) editor.current?.focus()
  })
  const keep = (id: string) => {
    clearTimeout(rest.current)
    if (read.current) keepState(under + id, read.current.place)
    // Once is enough: the owner can read on somewhere else before the page is hidden or closed.
    read.current = undefined
  }
  const leave = useEffectEvent(keep)
  useLayoutEffect(() => {
    if (!id) return
    const arrival = next.current
    next.current = {}
    read.current = taken.current = undefined
    const frame = requestAnimationFrame(() => arrive(id, arrival))
    // The page can end with the note open, on a phone without another word than that it is hidden.
    const life = new AbortController()
    const { signal } = life
    window.addEventListener('pagehide', () => leave(id), { signal })
    document.addEventListener('visibilitychange', () => document.hidden && leave(id), { signal })
    return () => {
      life.abort()
      cancelAnimationFrame(frame)
      leave(id)
    }
  }, [id])
  // The owner reads on somewhere else. While they do something here, the text stays where it is.
  const follow = useEffectEvent((note: string) => {
    if (note !== id) return void newer.current.add(note)
    if (!isAway()) return
    clearTimeout(rest.current)
    read.current = undefined
    take(readPlace(id) ?? top)
    editor.current?.showPlace(taken.current!.place)
  })
  useEffect(
    () =>
      watchState((key, by) => {
        if (by === 'device' && key.startsWith(under)) follow(key.slice(under.length))
      }),
    [],
  )
  // The place counts in the text of the other device.
  const grow = useEffectEvent(() => {
    if (taken.current && isTaken() && Date.now() - taken.current.time < arriving)
      editor.current?.showPlace(taken.current.place)
  })
  useEffect(() => grow(), [text])
  return {
    /** Where the next note opens. Set it before the note changes. */
    next,
    onScroll: (place?: Place) => {
      if (!id || isTaken()) return
      read.current = { place }
      clearTimeout(rest.current)
      rest.current = window.setTimeout(() => keep(id), resting)
    },
  }
}
