import type { ReactNode } from 'react'
import type { BlockLayout, Document, Entry } from '../api'
import type { Vault } from '../sync/types'

// A stretch of a note's source, with the text it had when it was taken.
// Offsets count UTF-16 units.
export interface Range {
  from: number
  to: number
  quote: string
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
export interface LayoutEdit extends Range {
  layout: BlockLayout
}
// What the rest of the app can ask of the editor.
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
