import { syntaxTree } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import type { BlockLayout } from '../api'
import { markdownSupport } from '../markdown/grammar'
import { buffer } from './buffer'
import { decorate } from './decorate'
import { commitLayout, dimensions, sizesFor } from './layout'
import type { PreviewSizes, SavedSize } from './resize'
import { parseTable, type TableModel } from './tableModel'
import type { EditorProps, LayoutEdit } from './types'
import { stillSize, type Still } from './video'
import { OtherNotes } from './views'
import { Rendered } from './widgets'

// The size of a block that is not on screen, as far as it is known.
function expectedSize(view: EditorView, sizes: PreviewSizes, block: Rendered, table?: TableModel) {
  const saved = sizes.get(block.from, block.kind)
  const guess = table
    ? table.rows.length * 40
    : block.kind === 'mermaid'
      ? Math.min(window.innerHeight * 0.6, 432)
      : 0
  return {
    width: saved?.width || view.contentDOM.clientWidth,
    height: saved?.height || sizes.measure(block.source) || guess,
  }
}

// The size to save for a block, or nothing to go back to its own size.
function newSize(
  view: EditorView,
  sizes: PreviewSizes,
  block: Rendered,
  host: HTMLElement | undefined,
  layout: BlockLayout,
  table?: TableModel,
): SavedSize | undefined {
  if (layout.reset) return
  const { from, kind } = block
  const frame = host?.querySelector<HTMLElement>(table ? '.fr-grid' : '.fr-frame')
  const measured = frame?.getBoundingClientRect() ?? expectedSize(view, sizes, block, table)
  const fullWidth = Math.round(
    parseFloat(getComputedStyle(view.scrollDOM).getPropertyValue('--ed-full')) || measured.width,
  )
  const request = layout.fullWidth ? { ...layout, width: fullWidth } : layout
  const size: SavedSize = {
    from,
    to: from + block.length,
    kind,
    ...dimensions(request, measured, sizes.get(from, kind), table?.rules.length),
  }
  if (table) return size
  if (!size.width) size.width = Math.round(measured.width)
  // An image's natural aspect ratio can differ from its previous
  // frame. Let the browser determine the height after decoding it.
  const image = frame?.querySelector<Still>('.fr-body > .fr-embed:only-child .fr-picture > :is(img, video)')
  const [wide, high] = image ? stillSize(image) : [0, 0]
  const picture = image || (!frame && (kind === 'embed' || /^<img\b/i.test(block.source)))
  if (picture && (request.width || request.widthScale)) size.height = 0
  else if (high && size.height) {
    size.width = Math.min(8192, Math.round((size.height * wide) / high))
    size.height = 0
    size.fullWidth = false
  } else if (!size.height && measured.width)
    size.height = Math.min(8192, Math.round((measured.height * size.width) / measured.width))
  return size
}

// Resolve the provider's exact excerpt with the same parser and block
// boundaries used by Live Preview, including blocks outside the viewport.
export function applyLayout(view: EditorView, props: EditorProps, base: string, edits: LayoutEdit[]) {
  const { state } = view
  const source = state.field(buffer),
    sizes = sizesFor.get(view)
  if (!sizes || base !== source.text || !edits.length || edits.length > 128) return false
  const seen = new Set<number>()
  const updates = []
  let tree = syntaxTree(state)
  const host = {
    props: { ...props, source: false, revealMarkup: false },
    open: props.onLink,
    sizes,
    others: new OtherNotes(),
  }
  // The blocks on screen, by where their Markdown starts.
  const drawn = new Map(
    Array.from(
      view.contentDOM.querySelectorAll<HTMLElement>('.folio-rendered, .folio-inline-rendered'),
      (element) => [view.posAtDOM(element), element],
    ),
  )
  for (const { from, to, quote, layout } of edits) {
    if (!quote || base.slice(from, to) !== quote) return false
    const start = source.cm(from),
      end = source.cm(to)
    if (tree.length < end) tree = markdownSupport.language.parser.parse(state.doc.toString())
    const region = { from: start, to: end, focused: false, ime: false, revealed: null, view: null }
    const matches: Rendered[] = []
    decorate(state, region, host, tree).ranges.between(start, end, (a, b, { spec }) => {
      if (spec.widget instanceof Rendered && a <= start && b >= end) matches.push(spec.widget)
    })
    const [block] = matches
    if (matches.length !== 1 || seen.has(block.from)) return false
    seen.add(block.from)
    const { kind } = block
    const table = kind === 'table' ? parseTable(block.source) : undefined
    if ((kind === 'table' && !table) || kind === 'gallery') return false
    updates.push({
      from: block.from,
      to: block.from + block.length,
      kind,
      before: sizes.get(block.from, kind),
      after: newSize(view, sizes, block, drawn.get(block.from), layout, table),
    })
  }
  commitLayout(view, updates)
  return true
}
