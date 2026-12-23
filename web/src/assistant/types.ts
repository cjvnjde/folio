import type { RefObject } from 'react'
import type { RunEvent } from '../api'
import type { RecentEditors } from '../editor/recent'
import type { EditorHandle, Range } from '../editor/types'
import type { Session } from '../session'
import type { Vault } from '../sync/types'

// How a run ended: its last event, with the request it answers.
export interface AssistantEvent extends RunEvent {
  requestId?: string
}
// The notes and files that go to the assistant with a prompt.
export interface ChatAttachments {
  autoIds?: string[]
  contextIds?: string[]
  linkIds?: string[]
}
export interface AIPreferences {
  enabled: boolean
}
// What the rest of the app can ask of the assistant.
export interface AssistantHandle {
  compose: (selection: Range | null) => void
  comment: (range: Range) => void
  commentMedia: (range: Range, create: boolean) => void
  showThread: (id: string) => void
  collapse: () => void
}
export interface AssistantProps {
  recent: RecentEditors
  dark: boolean
  session: Session
  preferences: AIPreferences
  vault: Vault
  editor: RefObject<EditorHandle | null>
  selection: Range | null
  rect: (DOMRect & { table?: 'cell' | 'cells' }) | null
  chatHost: HTMLElement | null
  minimized: boolean
  setMinimized: (value: boolean) => void
  showChat: () => void
  hideChat: () => void
  commentsHost: HTMLElement | null
  showComments: () => void
  hideComments: () => void
  onTag: (name: string) => void
  onError: (message: string) => void
}
