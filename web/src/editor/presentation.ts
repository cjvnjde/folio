import { Facet } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import type { Span } from './gallery'
import type { EditorProps } from './types'

export interface InlineSpan {
  from: number
  start: number
  end: number
  to: number
}
export interface Link extends InlineSpan {
  target: string
  wiki: boolean
}
export interface Presentation {
  hidden: DecorationSet
  links: Link[]
  focused: boolean
  // The block or equation whose Markdown is open for editing.
  revealed?: Span | null
  open: EditorProps['onLink']
  // Whether a link target is a file in the vault.
  exists: (target: string) => boolean
}
// Only Live Preview with concealed markup contributes this facet. Input
// handling uses the same delimiters that the user actually sees collapsed.
export const formatting = Facet.define<Presentation | null, Presentation | null>({
  combine: (values) => values[0] ?? null,
})
// The equation that is open for editing, in place of its Markdown.
export const openEquation = Facet.define<Span | null, Span | null>({
  combine: (values) => values[0] ?? null,
})
// A dynamic view whose toolbar is open, or a diagram that is being edited.
export interface OpenView extends Span {
  kind: 'view' | 'mermaid'
  // Whether its Markdown shows as well, above it.
  markdown: boolean
}
export const openView = Facet.define<OpenView | null, OpenView | null>({
  combine: (values) => values[0] ?? null,
})
// Where the YAML header ends that is drawn as the property table, or 0.
export const drawnHeader = Facet.define<number, number>({ combine: (values) => values[0] ?? 0 })
