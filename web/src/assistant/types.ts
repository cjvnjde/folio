import type { ChatInfo, Document, Entry } from '../api'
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
  /** Makes one of the chats of a note the one that shows. */
  showConversation: (noteId: string, id: string) => void
  /** Drops what is kept of a chat that was deleted. */
  forget: (chat: ChatInfo) => void
  collapse: () => void
}
/** A chat without a note: where it shows, and what the app does about it. */
export interface OwnChat {
  id: string
  /** The place for it: the whole page, or the right panel beside a note. */
  host: HTMLElement | null
  docked: boolean
  /** The bar above the page, for the name of the chat. In the panel it is part of the chat. */
  bar: HTMLElement | null
  /** Moves it between the page and the panel, if there is another place. */
  move?: () => void
  close: () => void
  create: () => void
  remove: (chat: ChatInfo) => void
  /** Tells what the chat is called, or nothing before its first message. */
  onTitle: (id: string, title: string) => void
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
  /** The chat without a note that shows, in place of the one of the note. */
  own?: OwnChat
  minimized: boolean
  setMinimized: (value: boolean) => void
  showChat: () => void
  hideChat: () => void
  commentsHost: HTMLElement | null
  showComments: () => void
  hideComments: () => void
  /** Tells how many comments are written and not sent, apart from the one that is open beside the note. */
  onUnsent: (comments: number) => void
  /** Tells which chats without a note have something new for the owner. */
  onNews: (chats: string[]) => void
  onTag: (name: string) => void
  /** Opens a note that was just made, with its title to fill in. */
  onCreated: (entry: Entry) => void
  onError: (message: string) => void
}

/** What a chat has to know of its note. One without a note has a key as the ID, and nothing else. */
export type Subject = Pick<Document, 'id' | 'path' | 'text'>

/** What every part of the assistant works with: the open note and its state. */
export interface Surface {
  book: Book
  page: PageState
  doc: Subject
  options: AssistantProps
}
/** The same for the comments. Only a note has them. */
export interface NoteSurface extends Surface {
  doc: Document
}
