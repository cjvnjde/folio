import type { AIConfig, Document, Entry, Hit, References, Revision, Tag, Thread } from '../api'

// The vault as the interface sees it: the entries and the open note, merged
// with the edits that are still on their way to the server, and the ways to
// change them. useVault provides it.
export interface Vault {
  ai: AIConfig
  setAI: (config: AIConfig) => void
  entries: Entry[]
  review?: { id: string; path: string; summary: string; cursor: number }
  loading: boolean
  status: string
  pending: number
  restoring: boolean
  online: boolean
  expired: boolean
  error: string
  // Current open document. edit updates memory synchronously, persists outbox async. Do not reset editor for echoes.
  doc: Document | null
  // Whether it is open now: false when the owner went on to another note meanwhile.
  open: (id: string | null) => Promise<boolean>
  read: (id: string) => Promise<Document>
  edit: (text: string) => void
  editOther: (base: Document, text: string) => Promise<void>
  flush: () => Promise<void>
  sync: () => Promise<void>
  create: (path: string, kind: 'folder' | 'note', text?: string) => Promise<Entry>
  move: (id: string, path: string) => Promise<void>
  trash: (id: string) => Promise<void>
  restore: (id: string, version?: Revision) => Promise<void>
  upload: (file: File, folder: string) => Promise<Entry>
  assetURL: (id: string) => Promise<string>
  thread: (thread: Thread, editMessageId?: string) => Promise<void>
  deleteThread: (thread: Thread) => Promise<void>
  search: (query: string, folder: string, signal?: AbortSignal) => Promise<{ hits: Hit[]; partial: boolean }>
  tags: (signal?: AbortSignal) => Promise<{ tags: Tag[]; partial: boolean }>
  // The first use in every note of a tag or one nested below it.
  tagged: (name: string, signal?: AbortSignal) => Promise<{ hits: Hit[]; partial: boolean }>
  links: (id: string, signal?: AbortSignal) => Promise<References>
  recovery?: { path: string; save: () => Promise<Entry> }
  exportPending: () => Promise<void>
  // Sends all changes, ends the session and removes the vault from this device.
  // Fails, still signed in, while anything here is not on the server.
  signOut: () => Promise<void>
  forget: () => Promise<void>
}
