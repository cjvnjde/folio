import type { Entry } from '../../api'
import { renderChart } from '../charts/drawChart'
import { colored, coloredBlock } from '../files/codeText'
import { htmlPreview, iframePreview } from '../media/htmlPreview'
import { renderView } from '../views/drawView'
import { OtherNotes } from '../views/views'
import { guessHeight } from './guessHeight'
import type { Context } from './markup'
import { readBlock, type special } from './source'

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
  { kind, source, table, input }: SpecialBlock,
  props: Parameters<typeof renderView>[2],
  signal: AbortSignal,
  others: OtherNotes,
  connectData?: Context['connectData'],
) {
  if (kind === 'chart') return renderChart(host, source, signal, (_, changed) => changed(table ?? null))
  if (kind === 'view') return renderView(host, source, props, signal, others)
  const connect = connectData && (() => connectData(input))
  const page = kind === 'frame' ? iframePreview(source, connect) : htmlPreview(source, connect)
  if (!page) throw new Error('Cannot show this page')
  host.replaceChildren(page)
}

/** What a view needs, without a way to change the notes that it shows. */
function viewProps({ props, inside }: Context, entries: Entry[]) {
  const { doc, read, assetURL, onLink, onError } = props
  return { doc: { ...doc, ...inside }, entries, read, assetURL, onLink, onError }
}

/** Draws a block of code of a note that nobody can edit here: its colors, or what it stands for. */
export async function drawCode(host: HTMLElement, info: string, code: string, ctx: Context) {
  const { lookups, others = new OtherNotes(), props, runs, signal } = ctx
  const block = readBlock(info, code)
  const isPage = block?.kind === 'page' || block?.kind === 'frame'
  if (!block || (isPage && !runs)) {
    const [source, language] = block ? [block.source, 'html'] : [code, info]
    // The text is there at once, so that nothing moves when the colors come.
    const plain = colored(source)
    host.replaceWith(plain)
    plain.replaceWith(await coloredBlock(source, language))
    return
  }
  const body = document.createElement('div')
  body.className = 'fr-body'
  const height = guessHeight(block)
  if (height) body.style.setProperty('--wait-height', `${height}px`)
  host.className = `fr-widget ${blockClasses[block.kind]}`
  host.replaceChildren(body)
  const draw = (entries: Entry[]) =>
    drawBlock(body, block, viewProps(ctx, entries), signal, others, ctx.connectData)
  if (block.kind === 'view') lookups.followAll(props.entries, (entries) => void draw(entries).catch(() => {}))
  await draw(props.entries)
}
