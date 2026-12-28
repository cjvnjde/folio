import { renderChart } from '../charts/drawChart'
import { coloredBlock } from '../files/codeText'
import { htmlPreview, iframePreview } from '../media/htmlPreview'
import type { EditorProps } from '../types'
import { renderView } from '../views/drawView'
import type { OtherNotes } from '../views/views'
import { compilePrint } from './compile'
import { Lookups } from './lookups'
import { markup } from './markup'
import { readBlock, type special } from './source'
import './render.css'

type SpecialBlock = NonNullable<ReturnType<typeof readBlock>>

/** The classes that have the styles of these blocks. */
export const blockClasses: Record<keyof typeof special, string> = {
  view: 'fr-view',
  chart: 'fr-chart',
  page: 'fr-interactive',
  frame: 'fr-srcdoc',
}

/** Draws a view, a chart or interactive HTML where nobody can edit it. */
export async function drawBlock(
  host: HTMLElement,
  { kind, source, table }: SpecialBlock,
  props: Parameters<typeof renderView>[2],
  signal: AbortSignal,
  others: OtherNotes,
) {
  if (kind === 'chart') return renderChart(host, source, signal, (_, changed) => changed(table ?? null))
  if (kind === 'view') return renderView(host, source, props, signal, others)
  const page = kind === 'frame' ? iframePreview(source) : htmlPreview(source)
  if (!page) throw new Error('Cannot show this page')
  host.replaceChildren(page)
}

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
) {
  const { doc } = props
  const content = (await compilePrint(source, signal)).join('')
  markup(
    host,
    content,
    {
      props,
      path: doc.path,
      lookups: new Lookups(),
      signal,
      trail: [`${doc.id}#`],
      remaining: { notes: 12, media: 24, formulas: 64 },
      async code(slot, info, code) {
        const block = readBlock(info, code)
        if (!block) return slot.replaceChildren(await coloredBlock(code, info))
        const body = document.createElement('div')
        body.className = 'fr-body'
        slot.className = `fr-widget ${blockClasses[block.kind]}`
        slot.replaceChildren(body)
        await drawBlock(body, block, props, signal, others)
      },
    },
    true,
  )
}
