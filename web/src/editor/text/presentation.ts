import { Facet, StateEffect, type EditorState, type Extension } from '@codemirror/state'
import type { DecorationSet, EditorView } from '@codemirror/view'
import type { Span } from './textChanges'
import type { EditorProps } from '../types'
import type { OtherNotes } from '../views/views'

export interface InlineSpan {
  from: number
  start: number
  end: number
  to: number
}
export interface Link extends InlineSpan {
  target: string
  wiki: boolean
  // The words of the target that the link has in its title.
  quote?: string
}
export interface Presentation {
  hidden: DecorationSet
  links: Link[]
  focused: boolean
  // The block or equation whose Markdown is open for editing.
  revealed?: Span | null
  open: EditorProps['onLink']
}
// Only Live Preview with concealed markup contributes this facet. Input
// handling uses the same delimiters that the user actually sees collapsed.
export const formatting = Facet.define<Presentation | null, Presentation | null>({
  combine: (values) => values[0] ?? null,
})
/** Whether an input method composes a word now, such as an accent with its letter. */
export const composing = StateEffect.define<boolean>()
// The equation that is open for editing, in place of its Markdown.
export const openEquation = Facet.define<Span | null, Span | null>({
  combine: (values) => values[0] ?? null,
})
/** The blocks with settings in YAML, by what is behind their fence. */
export const blockNames = new Map<string | undefined, 'view' | 'chart'>([
  ['folio-view', 'view'],
  ['folio-chart', 'chart'],
])
// A dynamic view or a chart whose toolbar is open, or a diagram or a picture that is being
// edited. A picture can be anywhere, such as in a gallery or a table.
export interface OpenView extends Span {
  kind: 'view' | 'chart' | 'mermaid' | 'embed'
  // Whether its Markdown shows as well, above it.
  markdown: boolean
}
export const openView = Facet.define<OpenView | null, OpenView | null>({
  combine: (values) => values[0] ?? null,
})
/** A block that the selection takes in as a whole. */
export interface Taken extends Span {
  /** Whether it is drawn as an element in place of its Markdown, and not line by line. */
  widget: boolean
  /** How far the frames of collapsible blocks around it move it in. */
  inset: number
}
/** The outermost blocks that the selection takes in, in order. */
export const takenBlocks = Facet.define<readonly Taken[], readonly Taken[]>({
  combine: (values) => values[0] ?? [],
})
// Where the YAML header ends that is drawn as the property table, or 0.
export const drawnHeader = Facet.define<number, number>({ combine: (values) => values[0] ?? 0 })
// The app around the note. Fields that offer files or properties find them here.
export interface Workspace {
  props: () => EditorProps
  others: OtherNotes
}
export const workspace = Facet.define<Workspace, Workspace | null>({
  combine: (values) => values[0] ?? null,
})
/**
 * Whether this is a message to the assistant. It is written like a note, but shows only text with
 * its formatting. A picture, a table, an equation and the like stay as their Markdown there.
 */
export const inMessage = Facet.define<boolean, boolean>({ combine: (values) => !!values[0] })
/** What the open cell of a table knows of the note around it. */
export interface CellPage {
  note: EditorView
  /** The pictures and other files that the cell showed before it opened, by their Markdown. */
  drawn: Map<string, Element>
}
/**
 * Set in the open cell of a table. It is written like a message, in one line and without blocks,
 * but shows everything that the cell shows when it is closed.
 */
export const inCell = Facet.define<CellPage, CellPage | null>({
  combine: (values) => values[0] ?? null,
})
/** The whole note, also for what somebody writes in the open cell of a table. */
export const wholeNote = (state: EditorState) => state.facet(inCell)?.note.state ?? state
/** What the note adds to an open cell: above all its preview, which draws the text there as well. */
export const cellDrawing = Facet.define<(page: CellPage) => Extension>()
/**
 * Whether the note shows its Markdown, all of it or around the caret, so that edits go where
 * they are made. `formatting` also has nothing while an input method composes a word.
 */
export function showsMarkup(state: EditorState) {
  const { source, revealMarkup } = state.facet(workspace)?.props() ?? {}
  return !!source || !!revealMarkup
}
