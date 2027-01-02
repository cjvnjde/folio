import type { ReactNode, RefObject } from 'react'
import type { BlockLayout, Document, Entry, NewPicture, ServerInfo } from '../api'
import type { SkinTone } from '../icons/emojiState'
import type { Vault } from '../sync/types'
import type { Patch, SourceRange } from '../markdown/passages'
import type { HighlightColorId, TextColorId } from '../markdown/textColors'
import type { SpellChecker } from '../spelling/spellChecker'
import type { VoiceNotes } from '../voice/voiceNotes'
import type { Alignment } from './text/alignment'
import type { CalloutType } from './marks/callouts'
import type { FilePlace, FileProps } from './parts/fullView'
import type { Place } from './readingPosition'
import type { ActiveColors } from './typing/colorFormat'

export type { ActiveColors, Alignment, HighlightColorId, TextColorId }
export type Format =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'highlight'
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
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
// What the insert menu and the "/" commands add. An equation, a footnote and inline
// code go into the text; the others are blocks of their own.
export type BlockKind =
  | CalloutType
  | 'equation'
  | 'footnote'
  | 'inlineCode'
  | 'emoji'
  | 'image'
  | 'pictures'
  | 'generate'
  | 'linked'
  | 'table'
  | 'divider'
  | 'callout'
  | 'details'
  | 'code'
  | 'flowchart'
  | 'sequence'
  | 'canvas'
  | 'sheet'
  | 'voice'
  | 'html'
  | 'view'
  | 'chart'
  | 'math'
  | 'file'
export interface LayoutEdit extends SourceRange {
  layout: BlockLayout
}
// What the rest of the app can ask of the editor.
export interface EditorHandle {
  /** Resizes blocks. A passage is found again when the text around it changed. */
  applyLayout(edits: LayoutEdit[]): boolean
  focus(): void
  // Start a new empty first line and put the caret on it.
  openFirstLine(): void
  // Writes the title into the places a template left for it.
  fillTitle(title: string): void
  // Selects the first blank to fill in, or returns false.
  focusBlank(): boolean
  // Show an empty properties table on a note without a YAML header.
  addProperties(): void
  find(query?: string): void
  jump(target: string | number, to?: number): void
  insert(text: string): void
  // Adds a link to a file on a line of its own below what is being read, and shows it there.
  addEmbed(link: string): boolean
  // Whether the text is being written, and not a field in the note such as a cell or a property.
  // Text types and new blocks have no place there, and do nothing.
  inText(): boolean
  insertBlock(kind: BlockKind): void
  format(kind: Format): void
  // The text type the selected lines share, or null when they differ.
  blockType(): Format | null
  // The text alignment the selected lines share, or null when they differ.
  alignment(): Alignment | null
  // The inline styles that all of the selected text has.
  formats(): Format[]
  // Active text color and highlight color across the current selection.
  colors(): ActiveColors
  setTextColor(id: TextColorId): void
  setHighlightColor(id: HighlightColorId): void
  dropNote(entry: Entry, x: number, y: number): void
  // Comes with a timing when text is about to slide to its new place.
  watchLayout(update: (motion?: KeyframeAnimationOptions) => void): () => void
  // Where the reader is: the caret while it is on screen, else the middle
  // of the visible text. A file offset; watchReading reports changes.
  readingOffset(): number
  watchReading(update: () => void): () => void
  coordsAt(offset: number): DOMRect | null
  getText(): string
  getSelection(): SourceRange | null
  highlightPassages(ranges: SourceRange[]): void
  // validate exact targets and remap if safe; single undo group, return false if stale.
  // Blocks can get another size in the same step. Their passages are those of the text after
  // the patches. Throws and changes nothing if one of them can't have its size.
  apply(base: string, patches: Patch[], sizes?: LayoutEdit[], mapped?: (patches: Patch[]) => void): boolean
  // The same for a change that the owner made elsewhere in the app, such as in a dialog.
  revise(base: string, patches: Patch[]): boolean

  /** Opens a file over the note, unless it is of a kind that has only a page of its own. */
  openFile(id: string, place?: FilePlace): boolean
  /** Goes to where the note shows a file, such as a picture, if it does. */
  showFile(id: string): boolean
  /** Shows a new editor where the reader was. One that the app still had is there already. */
  restorePlace(place: Place): void
  /** Goes where the reader was on another device. */
  showPlace(place: Place): void
}
// Holds the open editor. Empty while no note is open.
export type EditorRef = RefObject<EditorHandle | null>

/** Who checks the spelling: Folio with its dictionaries, the browser, or nobody. */
export type Spelling = SpellChecker | 'browser' | 'off'

export interface EditorProps extends FileProps {
  doc: Document
  source: boolean
  revealMarkup: boolean
  // Show spaces, tabs, line ends and other invisible characters.
  invisibles: boolean
  spelling: Spelling
  title: ReactNode
  // The title as typed so far.
  pageTitle: () => string
  /** Assisted tells that the assistant wrote the change. */
  onChange: (text: string, assisted: boolean) => void
  onSelection: (range: SourceRange | null, rect: DOMRect | null) => void
  // Shows the notes with a tag.
  onTag: (name: string) => void
  tags: Vault['tags']
  onMediaComment: (range: SourceRange, create: boolean) => void
  saveThread: Vault['thread']
  onThread: (id: string) => void
  read: Vault['read']
  // Changes a note that a dynamic view shows.
  editNote: Vault['editNote']
  createNote: Vault['create']
  onFiles: (files: File[]) => Promise<string>
  // Has a picture made. Gives its Markdown, or nothing when it is in the note already.
  onPaint: (prompt: string, picture: NewPicture, signal: AbortSignal) => Promise<string | undefined>
  imageModel?: string
  /** Whether the chat model can suggest emoji in the inline picker. */
  suggestEmoji?: boolean
  /** Default skin tone for emoji insertion. */
  skinTone?: SkinTone
  /** The MCP servers that a note can name for the assistant. See marks/serverNames.ts. */
  servers?: ServerInfo[]
  /** Suggests how the text goes on between two pieces of it. Missing while the owner has that off. */
  nextWords?: (before: string, after: string, signal: AbortSignal) => Promise<string>
  // Recordings and their words. A note that is only shown has none.
  voice?: VoiceNotes
  // Without a place when the note is at its top.
  onScroll: (place?: Place) => void
}
