import type { ChatInfo, Document, Entry } from '../api'
import type { OwnChat } from '../chats/useOwnChat'
import type { RecentEditors } from '../editor/recent'
import type { EditorProps, EditorRef } from '../editor/types'
import type { Quoted, SourceRange } from '../markdown/passages'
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
  /** Goes to the message field, and quotes something in it. */
  compose: (selection: Quoted | null) => void
  comment: (range: SourceRange) => void
  commentMedia: (range: SourceRange, create: boolean) => void
  showThread: (id: string) => void
  /**
   * Makes one of the chats of a note the one that shows, ready to write in. If the note only
   * opens now, `opened` tells whether it did, and the chat comes along with it.
   */
  showConversation: (noteId: string, id: string, opened?: Promise<boolean>) => void
  /** Drops what is kept of a chat that was deleted. */
  forget: (chat: ChatInfo) => void
  collapse: () => void
}
export interface AssistantProps {
  recent: RecentEditors
  dark: boolean
  /** Whether Markdown shows around the cursor, also in a message. */
  revealMarkup: boolean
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
  /** Whether the conversation shows in a panel, or in the sheet of a small screen, and not over the note. */
  chatBeside: boolean
  /** How high the owner made the conversation over the note, in pixels. */
  chatHeight?: number
  /** Without a height, it goes by the messages again. */
  setChatHeight: (height?: number) => void
  /** Whether something else is open in that place. */
  chatCovered: boolean
  showChat: () => void
  hideChat: () => void
  /** Moves the chat into its panel or over the note, where it then opens from now on. A small
      screen has only the sheet. */
  moveChat?: (beside: boolean) => void
  commentsHost: HTMLElement | null
  showComments: () => void
  hideComments: () => void
  /** Tells how many comments are written and not sent, apart from the one that is open beside the note. */
  onUnsent: (comments: number) => void
  /** Asks before it deletes a chat for good. */
  removeChat: (chat: ChatInfo) => void
  /** Tells which chat of the note is open, or nothing. */
  onNoteChat: (id: string) => void
  /** Tells which chats have something new for the owner. */
  onNews: (chats: string[]) => void
  /** The place in the bar above the page for what goes on in the other chats. */
  workHost: HTMLElement | null
  /** Opens a chat on its page, with its note if it has one. */
  goToChat: (chat: Pick<ChatInfo, 'id' | 'documentId'>) => void
  /** Opens a file from a list or a note in an answer. */
  onLink: EditorProps['onLink']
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
