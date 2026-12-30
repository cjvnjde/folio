import { useEffect, useEffectEvent } from 'react'
import type { Entry } from '../api'
import { keepState, readState } from '../sync/appState'
import { useAppState } from '../sync/useAppState'

/** What was opened beside a chat, in the order it came, and which of it was open last. */
interface Opened {
  ids: string[]
  last?: string
}

// Nobody finds anything among more, and they are kept for each chat.
const most = 20
const keyOf = (chat: string) => `notes:${chat}`

function parse(kept: unknown): Opened {
  const { ids, last } = (kept && typeof kept === 'object' ? kept : {}) as Partial<Opened>
  return {
    ids: Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [],
    last: typeof last === 'string' ? last : undefined,
  }
}
const joined = ({ ids }: Opened, id: string): Opened => ({
  ids: ids.includes(id) ? ids : [...ids, id].slice(-most),
  last: id,
})

/** Adds a note to those of a chat that is about to be beside it. */
export const joinNotes = (chat: string, id: string) =>
  keepState(keyOf(chat), joined(parse(readState(keyOf(chat))), id))
/** Forgets the notes of a chat that is gone. */
export const forgetNotes = (chat: string) => keepState(keyOf(chat), undefined)

/**
 * The notes and other files that were opened from a chat, or while it was beside them. All devices
 * have the same. While the chat is `beside` what is open, that is one of them.
 */
export function useChatNotes(chat: string, entries: Entry[], beside: boolean, open?: string) {
  const [opened, keep] = useAppState(keyOf(chat), parse)
  const join = useEffectEvent((id: string) => keep(joined(opened, id)))
  useEffect(() => {
    if (chat && beside && open) join(open)
  }, [chat, beside, open])
  const find = (id?: string) => entries.find((entry) => entry.id === id && !entry.deleted)
  const notes = opened.ids.flatMap((id) => find(id) ?? [])
  return {
    notes,
    /** The one to go back to. */
    last: find(opened.last) ?? notes.at(-1),
    leave(id: string) {
      const current = parse(readState(keyOf(chat)))
      keep({
        ids: current.ids.filter((other) => other !== id),
        last: current.last === id ? undefined : current.last,
      })
    },
  }
}
