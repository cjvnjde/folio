import type { ChatInfo, Document, Entry, UIAction } from '../../api'
import type { BesideChat, ChatPlace, OwnChat } from '../../chats/useOwnChat'
import type { RecentEditors } from '../../editor/recent'
import type { FilePlace } from '../../editor/parts/fullView'
import type { EditorProps, EditorRef } from '../../editor/types'
import type { Quoted, SourceRange } from '../../markdown/passages'
import type { Session } from '../../session/session'
import type { Vault } from '../../sync/types'
import type { Tasks } from '../../tasks/useTasks'
import type { Book } from '../run/book'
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
  /** Goes on in the chat that has just come beside this note. */
  write: (noteId: string) => void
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
  /** Whether the right-side chat panel is open (even before its portal host ref mounts). */
  chatOpen?: boolean
  /** The chat that has the whole page. */
  own?: OwnChat
  /** The chat that stays while the owner goes from note to note, in place of the one of the open note. */
  beside?: BesideChat
  /** The file that is open on a page of its own. */
  file?: string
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
  /** Gives a chat the whole page. A small screen has only the sheet. */
  maximizeChat?: (chat: ChatPlace) => void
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
  /** Opens a chat on its page, with its note or folder if it has one. */
  goToChat: (chat: ChatPlace) => void
  /** Reveals a folder in the file tree. */
  revealFolder?: (path: string) => void
  /** Follows a link of a comment, or of what is drawn in it. */
  onLink: EditorProps['onLink']
  /** Follows one of the chat, which stays beside the note that opens. */
  onChatLink: EditorProps['onLink']
  /** Opens a note or a file beside the chat, and goes to a place in it. */
  openBeside: (
    id: string,
    at?: { anchor?: string | number; to?: number; place?: Omit<FilePlace, 'page'> },
  ) => void
  /** Runs browser-only UI actions requested by the assistant once a run finishes. */
  onUIAction?: (actions: UIAction[], fromChat?: ChatPlace) => Promise<void> | void
  onTag: (name: string) => void
  onError: (message: string) => void
}

/**
 * Where a chat belongs: its note or folder, which can be another one than the note that is open.
 * A chat without a note or folder has a key as the ID, and nothing else.
 */
export type Subject = Pick<Document, 'id' | 'path'> & { kind?: Entry['kind'] }

/** What every part of the assistant works with: a chat, or the comments of a note, and their state. */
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
