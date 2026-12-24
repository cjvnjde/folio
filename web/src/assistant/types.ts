import type { Document, Entry } from '../api'
import type { RecentEditors } from '../editor/recent'
import type { EditorRef } from '../editor/types'
import type { SourceRange } from '../markdown/passages'
import type { Session } from '../session/session'
import type { Vault } from '../sync/types'
import type { Tasks } from '../tasks/useTasks'
import type { Book } from './book'
import type { PageState } from './pageState'

export interface AIPreferences {
  enabled: boolean
}
// What the rest of the app can ask of the assistant.
export interface AssistantHandle {
  compose: (selection: SourceRange | null) => void
  comment: (range: SourceRange) => void
  commentMedia: (range: SourceRange, create: boolean) => void
  showThread: (id: string) => void
  collapse: () => void
}
export interface AssistantProps {
  recent: RecentEditors
  dark: boolean
  session: Session
  preferences: AIPreferences
  vault: Vault
  /** The notes that were open or changed last, without the one that is open. */
  recentNotes: Entry[]
  tasks: Tasks
  editor: EditorRef
  selection: SourceRange | null
  rect: (DOMRect & { table?: 'cell' | 'cells' }) | null
  chatHost: HTMLElement | null
  minimized: boolean
  setMinimized: (value: boolean) => void
  showChat: () => void
  hideChat: () => void
  commentsHost: HTMLElement | null
  showComments: () => void
  hideComments: () => void
  /** Tells how many comments are written and not sent, apart from the one that is open beside the note. */
  onUnsent: (comments: number) => void
  onTag: (name: string) => void
  /** Opens a note that was just made, with its title to fill in. */
  onCreated: (entry: Entry) => void
  onError: (message: string) => void
}

/** What every part of the assistant works with: the open note and its state. */
export interface Surface {
  book: Book
  page: PageState
  doc: Document
  options: AssistantProps
}
