import type { RefObject, ReactNode } from 'react'
export interface Entry {
  id: string
  path: string
  kind: 'note' | 'folder' | 'asset'
  revision: number
  hash: string
  size: number
  deleted?: boolean
  trashGroup?: string
}
export interface Passage extends Range {
  id: number
}
export interface Message {
  passages?: Passage[]
  id: string
  author: string
  text: string
  at: string
}
export interface Range {
  from: number
  to: number
  quote: string
}
export interface Thread extends Range {
  id: string
  documentId: string
  baseRevision: number
  visible: string
  prefix: string
  suffix: string
  status: 'open' | 'resolved' | 'detached'
  updatedAt: string
  messages: Message[]
}
export interface Document extends Entry {
  text: string
  threads: Thread[]
}
export interface Hit {
  id: string
  path: string
  excerpt: string
  from: number
}
// A tag as most notes spell it, with the notes that use it.
export interface Tag {
  name: string
  notes: string[]
}
export interface Revision extends Entry {
  branchFrom?: number
  at: string
  source: string
  actor: string
  merge?: string
  alternative?: string // Empty text is a restorable alternative.
  text?: string
}
export interface Receipt extends Entry {
  opId: string
  cursor: number
  merge?: string
  text?: string
}
export interface SyncFailure {
  error: string
  failedOpId: string
  receipts: Receipt[]
  purged?: boolean
}
export interface Operation {
  opId: string
  deviceId: string
  deviceSequence: number
  entityId: string
  kind: 'create' | 'edit' | 'move' | 'trash' | 'restore' | 'thread' | 'asset'
  fileKind?: Entry['kind']
  path?: string
  baseRevision: number
  parentOpId?: string
  editedAt: string
  clockOffsetMs?: number
  text?: string
  baseText?: string
  thread?: Thread
  editMessageId?: string
  deleteThread?: boolean
  restoreRevision?: number
}
export interface Session {
  vaultId: string
  ownerId: string
  deviceId: string
  vaultName: string
  serverTime: string
  ai: {
    configured: boolean
    endpoint: string
    model: string
    defaultEffort?: string
    models: Record<string, string[]>
    imageModel?: string
    imageModels?: string[]
  }
  theme: 'system' | 'light' | 'dark'
  vimMode: boolean
  assets: string
  uploadLimit: number
  trusted: boolean
}
export interface ProposedEdit {
  layout?: BlockLayout
  from: number
  to: number
  expected: string
  replacement: string
}
export type VaultAction =
  | { kind: 'edit'; path: string; entry: Entry; edits: ProposedEdit[] }
  | { kind: 'move'; path: string; entry: Entry; to: string }
  | { kind: 'create_note'; path: string; text: string }
  | { kind: 'create_folder'; path: string }
export type EditOutcome = 'applied' | 'skipped' | 'partial'
export interface AssistantEvent {
  requestId?: string
  progress?: string
  delta?: string
  reply?: string
  edits?: ProposedEdit[]
  actions?: VaultAction[]
  done?: boolean
  error?: string
}
export interface Vault {
  ai: Session['ai']
  setAI: (config: Session['ai']) => void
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
  open: (id: string | null) => Promise<void>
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
  links: (id: string, signal?: AbortSignal) => Promise<{ inbound: Hit[]; outbound: Hit[] }>
  recovery?: { path: string; save: () => Promise<Entry> }
  exportPending: () => Promise<void>
  forget: () => Promise<void>
}
export interface Patch extends Range {
  replacement: string
}
export type Format =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'code'
  | 'link'
  | 'text'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'number'
  | 'task'
  | 'quote'
// What the insert menu and the "/" commands add. An equation and inline code
// go into the text; the others are blocks of their own.
export type BlockKind =
  | 'equation'
  | 'inlineCode'
  | 'image'
  | 'pictures'
  | 'generate'
  | 'linked'
  | 'table'
  | 'divider'
  | 'callout'
  | 'details'
  | 'code'
  | 'diagram'
  | 'html'
  | 'view'
  | 'chart'
  | 'math'
  | 'file'
export interface ChatAttachments {
  autoIds?: string[]
  contextIds?: string[]
  linkIds?: string[]
}

export interface BlockLayout {
  fullWidth?: boolean
  width?: number
  height?: number
  widthScale?: number
  heightScale?: number
  columnWidths?: number[]
  equalColumns?: boolean
  reset?: boolean
}
export interface LayoutEdit extends Range {
  layout: BlockLayout
}
export interface EditorHandle {
  applyLayout(base: string, edits: LayoutEdit[]): boolean
  focus(): void
  // Start a new empty first line and put the caret on it.
  openFirstLine(): void
  // Writes the title into the places a template left for it.
  fillTitle(title: string): void
  // Selects the first blank to fill in, or returns false.
  focusBlank(): boolean
  // Show an empty properties table on a note without a YAML header.
  addProperties(): void
  find(): void
  jump(target: string | number, to?: number): void
  insert(text: string): void
  insertBlock(kind: BlockKind): void
  format(kind: Format): void
  // The text type the selected lines share, or null when they differ.
  blockType(): Format | null
  // The inline styles that all of the selected text has.
  formats(): Format[]
  dropNote(entry: Entry, x: number, y: number): void
  // Comes with a timing when text is about to slide to its new place.
  watchLayout(update: (motion?: KeyframeAnimationOptions) => void): () => void
  // Where the reader is: the caret while it is on screen, else the middle
  // of the visible text. A file offset; watchReading reports changes.
  readingOffset(): number
  watchReading(update: () => void): () => void
  coordsAt(offset: number): DOMRect | null
  getText(): string
  getSelection(): Range | null
  highlightPassages(ranges: Range[]): void
  // validate exact targets and remap if safe; single undo group, return false if stale
  apply(base: string, patches: Patch[], mapped?: (patches: Patch[]) => void): boolean
  scrollTop(): number
  restoreScroll(top: number): void
}
export interface EditorProps {
  doc: Document
  source: boolean
  revealMarkup: boolean
  // Show spaces, tabs, line ends and other invisible characters.
  invisibles: boolean
  // Comments are AI threads. Without AI, hide every way to start one.
  comments: boolean
  dark: boolean
  vimMode: boolean
  onSave: () => void
  entries: Entry[]
  title: ReactNode
  // The title as typed so far.
  pageTitle: () => string
  onChange: (text: string) => void
  onSelection: (range: Range | null, rect: DOMRect | null) => void
  onLink: (target: string, wiki: boolean, sourcePath?: string) => void
  // Shows the notes with a tag.
  onTag: (name: string) => void
  tags: Vault['tags']
  onMediaComment: (range: Range, create: boolean) => void
  saveThread: Vault['thread']
  onThread: (id: string) => void
  read: Vault['read']
  assetURL: Vault['assetURL']
  onFiles: (files: File[]) => Promise<string>
  // Store one file beside the note's other attachments.
  onUpload: (file: File) => Promise<Entry>
  imageModel?: string
  onScroll: (top: number) => void
  onError: (message: string) => void
}
export interface AssistantHandle {
  compose: (selection: Range | null) => void
  comment: (range: Range) => void
  commentMedia: (range: Range, create: boolean) => void
  showThread: (id: string) => void
  collapse: () => void
}
export interface ImageRequest {
  prompt: string
  model?: string
  source?: Pick<Entry, 'id' | 'hash'>
}
export interface ImageComment {
  source: Pick<Entry, 'id' | 'hash'>
  prompt: string
  history: Pick<Message, 'author' | 'text'>[]
  // Marks already drawn on the picture, which the assistant may replace.
  marks?: PlacedMark[]
}
export type ImageDecision = { reply: string; layout?: BlockLayout } | { edit: string } | { draw: Drawing }
// Points run from 0 to 1000 along each side of the picture.
export interface Mark {
  kind: 'line' | 'arrow' | 'rect' | 'ellipse' | 'pen' | 'highlighter' | 'text'
  color?: string
  size?: string
  points: { x: number; y: number }[]
  text?: string
}
export interface PlacedMark {
  id: number
  kind: Mark['kind']
  color: string
  from: { x: number; y: number }
  to: { x: number; y: number }
  text?: string
}
export interface Drawing {
  marks: Mark[]
  remove?: number[]
}
export interface AIPreferences {
  enabled: boolean
}
export interface AssistantProps {
  recent: import('./editor/recent').RecentEditors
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
