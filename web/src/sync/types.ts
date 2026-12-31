import type { AIConfig, CanvasCall, CanvasResult, Document, Entry, Hit, Revision, Tag, Thread } from '../api'

// The vault as the interface sees it. useVault provides it.

/**
 * What to show: the entries and the open note, merged with the edits that are
 * still on their way to the server. Every change makes a new object.
 */
export interface VaultState {
  ai: AIConfig
  entries: Entry[]
  /** The open note. It includes every keystroke at once, also before it is saved. */
  doc: Document | null
  review?: { id: string; path: string; summary: string; cursor: number }
  loading: boolean
  /** The server confirmed the entries since this page was opened. */
  checked: boolean
  status: string
  pending: number
  restoring: boolean
  online: boolean
  expired: boolean
  error: string
  /** The error is only about files that are missing on this device. All changes are safe. */
  incomplete: boolean
  recovery?: { path: string; save: () => Promise<Entry> }
}

/** Results that lack notes which are not on this device are partial. */
interface Found {
  hits: Hit[]
  partial: boolean
}

/** What the page has of an attachment that is open for changes. */
export interface AssetPage {
  /** The content as it is now. */
  read: () => string
  /** Shows what another device made of it. */
  show: (text: string) => void
}
export interface OpenedAsset {
  text: string
  /** Call it after every change. It is saved soon after, and sent once a minute. */
  changed: () => void
  /**
   * Saves and sends the last changes. Gives the hash of the content, or fails if this device
   * can't save it. Once the page is `gone`, changes that are too large to save are given up.
   */
  close: (gone?: boolean) => Promise<string>
}

/** Finds out how a canvas looks after some changes. */
export type CanvasReader = (vault: () => Vault, call: CanvasCall) => Promise<CanvasResult>

/** What changes beside the vault: scheduled tasks, the list of chats, or AI settings. */
export type News = 'tasks' | 'chats' | 'ai'

/**
 * What all devices share beside the vault. How notes look, which is not in their Markdown: the
 * sizes of blocks and what is collapsed. And how the owner left the app.
 */
export type Look = 'sizes' | 'folds' | 'state'

/**
 * The ways to read and change the vault. They never change, so effects and
 * callbacks can depend on them without running again at every keystroke.
 */
export interface VaultActions {
  setAI: (config: AIConfig) => void
  /** Answers agents that ask for a canvas, until the returned function is called. */
  lookWith: (look: CanvasReader) => () => void
  /** Hears when tasks or chats start, end or change on the server. */
  watch: (what: News, heard: () => void) => () => void
  /** What is at a path, also right after a change. */
  at: (path: string) => Entry | undefined
  /** Whether it is open now: false when the owner went on to another note meanwhile. */
  open: (id: string | null) => Promise<boolean>
  read: (id: string) => Promise<Document>
  /**
   * Changes the text of the open note and saves it soon after. Text for a note
   * that is no longer open is left out, so that it can never end up in another.
   *
   * Assisted is for what the assistant did, here and below. A scheduled task that the
   * owner turned on doesn't go on with such a change before they agree to it.
   */
  edit: (id: string, text: string, assisted?: boolean) => void
  /** For the text of a voice note, in a note that is not open. */
  editOther: (base: Document, text: string) => Promise<void>
  /**
   * Changes the newest text of a note, whether it is open, waits to be sent or neither.
   * Gives the text before and after. An error in `change` leaves the note as it is.
   */
  editNote: (
    id: string,
    change: (text: string) => string,
    assisted?: boolean,
  ) => Promise<{ before: string; after: string }>
  flush: () => Promise<void>
  sync: () => Promise<void>
  create: (path: string, kind: 'folder' | 'note', text?: string, assisted?: boolean) => Promise<Entry>
  move: (id: string, path: string, assisted?: boolean) => Promise<void>
  trash: (id: string) => Promise<void>
  restore: (id: string, version?: Revision, assisted?: boolean) => Promise<void>
  upload: (file: File, folder: string) => Promise<Entry>
  assetURL: (id: string) => Promise<string>
  /** Opens an attachment that the page can change, such as a canvas. */
  openAsset: (id: string, page: AssetPage) => Promise<OpenedAsset>
  /** The newest version of an attachment, also what is not saved yet. */
  readAsset: (id: string) => Promise<string>
  /** Changes an attachment that is not open. */
  editAsset: (id: string, change: (text: string) => Promise<string>) => Promise<void>
  thread: (thread: Thread, editMessageId?: string) => Promise<void>
  deleteThread: (thread: Thread) => Promise<void>
  search: (query: string, folder: string, signal?: AbortSignal) => Promise<Found>
  searchSemantic: (query: string, folder: string, signal?: AbortSignal) => Promise<Hit[]>
  tags: (signal?: AbortSignal) => Promise<{ tags: Tag[]; partial: boolean }>
  /** The first use in every note of a tag or one nested below it. */
  tagged: (name: string, signal?: AbortSignal) => Promise<Found>
  /** The links to a note or file. */
  links: (id: string, signal?: AbortSignal) => Promise<Found>
  exportPending: () => Promise<void>
  /**
   * Sends all changes, ends the session and removes the vault from this device.
   * Fails, still signed in, while anything here is not on the server.
   */
  signOut: () => Promise<void>
}

export interface Vault extends VaultState, VaultActions {
  /** Only the ways to change the vault, for code that has no use for its state. */
  actions: VaultActions
}
