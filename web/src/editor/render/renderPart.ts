import type { EditorProps } from '../types'
import { OtherNotes } from '../views/views'
import { compilePrint } from './compile'
import { drawCode } from './drawCode'
import { Lookups } from './lookups'
import { markup, type Context } from './markup'
import './render.css'

/** What a note shows where nobody can edit it. */
export const reading = (props: Context['props'], signal: AbortSignal, others?: OtherNotes): Context => ({
  props,
  path: props.doc.path,
  lookups: new Lookups(),
  signal,
  trail: [`${props.doc.id}#`],
  remaining: { notes: 12, media: 24, formulas: 64 },
  others,
  code: drawCode,
})

/**
 * Shows a part of a note as it looks there, with nothing to edit. The Markdown comes from
 * `partOf`. It is done when the text is there. Pictures and diagrams come after it.
 */
export async function renderPart(
  host: HTMLElement,
  source: string,
  props: EditorProps,
  signal: AbortSignal,
  others: OtherNotes,
  connectData?: Context['connectData'],
) {
  const content = (await compilePrint(source, signal)).join('')
  markup(host, content, { ...reading(props, signal, others), runs: true, connectData }, true)
}
