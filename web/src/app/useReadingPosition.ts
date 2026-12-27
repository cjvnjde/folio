import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import type { Place } from '../editor/readingPosition'
import type { EditorRef } from '../editor/types'
import { readStoredJSON, store } from '../lib/storage'

/** A heading, block or comment by name, or an offset in the text. */
export type Jump = string | number

/** Where to go in a note that is about to open. */
export interface Arrival {
  jump?: Jump
  // Selects up to here from an offset.
  to?: number
  // Puts the caret into the note.
  focus?: boolean
  // It was just created, and starts with what there is to fill in.
  created?: boolean
}

function readPlace(key: string) {
  const place = readStoredJSON(key) as Place | null
  if (Number.isFinite(place?.at) && Number.isFinite(place?.gap)) return place
}

/** Opens each note where a link leads to, or else where it was left. */
export function useReadingPosition({
  id,
  storageKey,
  editor,
  jumpTo,
}: {
  // The open note.
  id?: string
  storageKey: string
  editor: EditorRef
  jumpTo: (target: Jump, to?: number) => void
}) {
  const next = useRef<Arrival>({})
  // Without a place for a note that was left at its top.
  const places = useRef(new Map<string, Place | undefined>())
  const key = (id: string) => `${storageKey}scroll.${id}`
  const arrive = useEffectEvent((id: string, { jump, to, focus, created }: Arrival) => {
    if (jump !== undefined) return jumpTo(jump, to)
    const place = places.current.has(id) ? places.current.get(id) : readPlace(key(id))
    if (place) editor.current?.restorePlace(place)
    if (focus && !(created && editor.current?.focusBlank())) editor.current?.focus()
  })
  // A note that nobody scrolled since the start of the app is still where it was before.
  const leave = useEffectEvent((id: string) => {
    if (!places.current.has(id)) return
    const place = places.current.get(id)
    store(key(id), place ? JSON.stringify(place) : null)
  })
  useLayoutEffect(() => {
    if (!id) return
    const arrival = next.current
    next.current = {}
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
  return {
    /** Where the next note opens. Set it before the note changes. */
    next,
    onScroll: (place?: Place) => {
      if (id) places.current.set(id, place)
    },
  }
}
