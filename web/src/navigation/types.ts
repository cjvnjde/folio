import type { ReactNode, Ref } from 'react'
import type { ChatInfo, Entry } from '../api'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'

// What the rest of the app can ask of the sidebar.
export interface NavigationHandle {
  // Opens the search, in the notes with a tag if there is one.
  search: (tag?: string) => void
  reveal: (path: string) => void
  create: (kind: 'note' | 'folder', parent?: string) => void
}
export interface NavigationProps {
  ref?: Ref<NavigationHandle>
  session: Session
  vault: Vault
  /** The few notes to go back to, in an order that stays while a note is open. */
  recent: Entry[]
  /** All notes, the ones that were open or changed last first, without the one that is open. */
  latest: Entry[]
  active: string
  onOpen: (id: string, anchor?: string | number, to?: number) => void
  onCreated: (entry: Entry) => void
  onDropNote: (entry: Entry, x: number, y: number) => void
  onSignOut: () => void
  onShowTree: () => void
  onClose: () => void
  onError: (message: string) => void
  /** Starts a chat without a note. */
  onChat?: () => void
  /** Opens a chat that the search found. */
  onOpenChat?: (chat: ChatInfo) => void
  /** The last of those chats. */
  chats?: ReactNode
  /** Leads to the scheduled tasks, if there are any. */
  scheduled?: ReactNode
  footer?: ReactNode
}
