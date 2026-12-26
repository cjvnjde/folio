import type { EditorView } from '@codemirror/view'
import { keyboardClosed } from '../../ui/typing'
import type { Picture } from '../media/gallery'
import type { Block } from './render'
import type { Span } from '../text/textChanges'

/** A block of the note on the page, for the parts that let one work with it. */
export interface BlockElement {
  readonly host: HTMLElement
  readonly view: EditorView
  readonly kind: Block
  /** Whether it has lines of its own, instead of being part of the text. */
  readonly block: boolean
  readonly source: string
  /** The file that an embed shows. */
  readonly target?: string
  /** The pictures of a gallery, by their place in its source. */
  readonly pictures: Picture[]
  /** Whether a click shows the Markdown of the block. */
  readonly revealMarkup: boolean
  /** Where its Markdown is now. */
  readonly span: () => Span
}

/** Ends the choice of a picture. That isn't writing yet, so a phone keeps its keyboard closed. */
export function settle(view: EditorView) {
  if (keyboardClosed()) view.contentDOM.blur()
  else view.focus()
}
