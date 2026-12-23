import { Facet } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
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
  revealed?: { from: number; to: number } | null
  open: EditorProps['onLink']
  // Whether a link target is a file in the vault.
  exists: (target: string) => boolean
}
// Only Live Preview with concealed markup contributes this facet. Input
// handling uses the same delimiters that the user actually sees collapsed.
export const formatting = Facet.define<Presentation | null, Presentation | null>({
  combine: (values) => values[0] ?? null,
})
// Where the YAML header ends that is drawn as the property table, or 0.
export const drawnHeader = Facet.define<number, number>({ combine: (values) => values[0] ?? 0 })
