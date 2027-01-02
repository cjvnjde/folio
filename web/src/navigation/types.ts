import type { ReactNode, Ref } from 'react'
import type { ChatInfo, Entry } from '../api'
import type { Session } from '../session/session'
import type { Hiding } from '../sync/hidden'
import type { Pins } from '../sync/pins'
import type { Vault } from '../sync/types'

// What the rest of the app can ask of the sidebar.
export interface NavigationHandle {
  // Opens the search, in the notes with a tag or pre-filled with a query if given.
  search: (tag?: string, query?: string) => void
  trash: () => void
  closeDialog: () => void
  reveal: (path: string) => void
  create: (kind: 'note' | 'folder', parent?: string) => void
}
export interface NavigationProps {
  ref?: Ref<NavigationHandle>
  session: Session
  vault: Vault
  /** Whether AI features are enabled on this device (also gates semantic search). */
  aiEnabled?: boolean
  /** The few notes to go back to, in an order that stays while a note is open. */
  recent: Entry[]
  /** All notes, the ones that were open or changed last first, without the one that is open. */
  latest: Entry[]
  active: string
  /** Which files the owner hid. */
  hiding: Pick<Hiding, 'choices' | 'choose'>
  /** What the owner keeps in view above the tree. */
  pins: Pins
  /** `words` are to be marked where it opens. */
  onOpen: (id: string, anchor?: string | number, focus?: boolean, words?: string) => void
  /** Opens a note or file in a new workspace tab. */
  onOpenTab?: (id: string, anchor?: string | number, focus?: boolean, words?: string) => void
  onCreated: (entry: Entry) => void
  onDropNote: (entry: Entry, x: number, y: number) => void
  onShowTree: () => void
  onClose: () => void
  onError: (message: string) => void
  /** What the list of chats needs, if there is an AI. */
  chats?: {
    /** The chat that is open. */
    active: string
    /** Those that have something new to read or to answer. */
    news: string[]
    /** Starts one without a note. */
    create: () => void
    /** Starts one anchored to a folder. */
    createInFolder: (folderId: string) => void
    open: (chat: ChatInfo) => void
    /** Asks before it deletes one for good. */
    remove: (chat: ChatInfo) => void
  }
  /** Leads to the skills. */
  skills?: ReactNode
  /** Leads to the automations. */
  scheduled?: ReactNode
  footer?: ReactNode
}
