import type { ReactNode } from 'react'
import type { Entry } from '../api'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'

// What the rest of the app can ask of the sidebar.
export interface NavigationHandle {
  // Opens the search, in the notes with a tag if there is one.
  search(tag?: string): void
  reveal(path: string): void
  create(kind: 'note' | 'folder', parent?: string): void
  rename(entry: Entry): void
  copy(entry: Entry): void
  copyLink(entry: Entry): void
  trash(entries: Entry[]): void
  collapse(): void
}
export interface NavigationProps {
  session: Session
  vault: Vault
  active: string
  onOpen: (id: string, anchor?: string | number, to?: number) => void
  onCreated: (entry: Entry) => void
  onDropNote: (entry: Entry, x: number, y: number) => void
  onSignOut: () => void
  onShowTree: () => void
  onClose: () => void
  onError: (message: string) => void
  footer?: ReactNode
}
