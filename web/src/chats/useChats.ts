import { useEffect, useRef, useState } from 'react'
import { getChats, type ChatInfo, type ChatKind } from '../api'
import { errorMessage } from '../lib/errors'
import type { Vault } from '../sync/types'
import { useStableCallback } from '../ui/useStableCallback'

const page = 100

const isKind = (chat: ChatInfo, kind: ChatKind) =>
  kind === 'all' ||
  (kind === 'own' && !chat.documentId) ||
  (kind === 'folder' && !!chat.documentId && !!chat.folder) ||
  (kind === 'note' && !!chat.documentId && !chat.folder)

/**
 * The chats of a kind, the latest first. It asks the server only while they are shown, and
 * keeps what it has for the next time and for when there is no connection. At first it gets
 * so many of them as `start` says.
 */
export function useChats(kind: ChatKind, possible: boolean, watch: Vault['watch'], start = page) {
  const [size, setSize] = useState(start)
  const [found, setFound] = useState<{ kind: ChatKind; chats: ChatInfo[]; more: boolean }>()
  const [error, setError] = useState('')
  const asking = useRef<AbortController>(undefined)

  const refresh = useStableCallback(async () => {
    asking.current?.abort()
    const { signal } = (asking.current = new AbortController())
    try {
      // By ID, because a new chat moves the others on to the next page.
      const chats = new Map<string, ChatInfo>()
      let more = true
      for (let offset = 0; more && offset < size; offset += page) {
        const next = await getChats({ kind, limit: page, offset }, signal)
        for (const chat of next.chats) chats.set(chat.id, chat)
        more = !!next.more
      }
      if (signal.aborted) return
      setFound({ kind, chats: [...chats.values()], more })
      setError('')
    } catch (reason) {
      if (!signal.aborted) setError(errorMessage(reason))
    }
  })
  useEffect(() => {
    if (!possible) return
    void refresh()
    const stop = watch('chats', () => void refresh())
    return () => {
      asking.current?.abort()
      stop()
    }
  }, [possible, kind, size, watch, refresh])

  return {
    /** What is known of them so far. */
    chats: found?.chats.filter((chat) => isKind(chat, kind)) ?? [],
    known: found?.kind === kind,
    /** Shows more, if there are more. */
    more: found?.kind === kind && found.more ? () => setSize(size + page) : undefined,
    error,
    refresh,
  }
}
