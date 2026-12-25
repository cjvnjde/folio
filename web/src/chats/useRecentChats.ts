import { useEffect, useState } from 'react'
import { getChats, type ChatInfo } from '../api'
import type { Vault } from '../sync/types'

/** How many chats the sidebar has room for. */
const rows = 3

/** The last chats without a note, or nothing at all while there is no chat anywhere. */
export function useRecentChats({ online, expired, watch }: Vault, enabled: boolean) {
  const [chats, setChats] = useState<ChatInfo[]>()
  const possible = enabled && online && !expired
  useEffect(() => {
    if (!possible) return
    // What the server says last counts, however long an answer before it takes.
    let turn = 0
    async function ask() {
      const mine = ++turn
      const { chats } = await getChats({ own: true, limit: rows })
      const some = chats.length > 0 || (await getChats({ limit: 1 })).chats.length > 0
      if (mine === turn) setChats(some ? chats : undefined)
    }
    // The list of before stays until the server can be asked again.
    const heard = () => void ask().catch(() => {})
    heard()
    const stop = watch('chats', heard)
    return () => {
      turn = -1
      stop()
    }
  }, [possible, watch])
  return enabled ? chats : undefined
}
