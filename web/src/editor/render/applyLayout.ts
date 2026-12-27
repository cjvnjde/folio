import { syntaxTree } from '@codemirror/language'
import type { EditorView } from '@codemirror/view'
import type { BlockLayout } from '../../api'
import { markdownSupport } from '../../markdown/grammar'
import { linkedFile, tablePath } from '../../vault/fileTypes'
import { buffer } from '../text/buffer'
import { decorate } from '../preview/decorate'
import { commitLayout, dimensions, sizesFor } from './layout'
import { boardHeights, hasShape, heightOf, narrowestView, resizes, rowHeights, shapeOf } from './resizable'
import { maximum, type PreviewSizes, type SavedSize } from '../parts/resize'
import { parseTable, type TableModel } from '../tables/tableModel'
import type { EditorProps, LayoutEdit } from '../types'
import { readSettings } from '../views/viewSettings'
import { OtherNotes } from '../views/views'
import { Rendered } from '../preview/widgets'

const savedFor = (sizes: PreviewSizes, { from, kind, length }: Rendered) =>
  sizes.get(from, kind, from + length)

// The size of a block that is not on screen, as far as it is known.
function expectedSize(view: EditorView, sizes: PreviewSizes, block: Rendered, table?: TableModel) {
  const saved = savedFor(sizes, block)
  const guess = table
    ? table.rows.length * 40
    : block.kind === 'mermaid'
      ? Math.min(window.innerHeight * 0.6, 432)
      : 0
  return {
    width: saved?.width || view.contentDOM.clientWidth,
    height: heightOf(saved, hasShape(block)) || sizes.measure(block.source) || guess,
  }
}

function viewLayout(source: string) {
  try {
    return readSettings(source).layout
  } catch {
    return
  }
}

// Whether a block can have the size that was asked for. A row of pictures has a height only, and a
// wider row is a higher one. Of the views only a board has a height.
function fits(block: Rendered, host: HTMLElement | undefined, layout: BlockLayout) {
  const { fullWidth, width, height, heightScale } = layout
  switch (block.kind) {
    case 'table':
      return true
    case 'gallery':
      return !fullWidth && !width
    case 'view': {
      const shown = viewLayout(block.source)
      return !!shown && (shown === 'board' || (!height && !heightScale))
    }
    default:
      return !host || resizes(host)
  }
}

// The height of a row of pictures.
function rowHeight(
  view: EditorView,
  sizes: PreviewSizes,
  block: Rendered,
  host: HTMLElement | undefined,
  { widthScale, ...layout }: BlockLayout,
) {
  const frame = host?.querySelector<HTMLElement>('.fr-frame')
  const heights = frame && rowHeights(frame)
  const measured = { width: 0, height: heights?.shown ?? expectedSize(view, sizes, block).height }
  const size = dimensions({ heightScale: widthScale, ...layout }, measured)
  return heights ? heights.sized(size.height) : size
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
  const place = { from, to: from + block.length, kind }
  if (kind === 'gallery') return { ...place, ...rowHeight(view, sizes, block, host, layout) }
  const shaped = hasShape(block)
  const frame = host?.querySelector<HTMLElement>(table ? '.fr-grid' : '.fr-frame')
  const box = (shaped && frame && shapeOf(frame)) || frame
  const board = kind === 'view' && frame ? boardHeights(frame) : undefined
  const { width, height } = box?.getBoundingClientRect() ?? expectedSize(view, sizes, block, table)
  const measured = { width, height: board?.shown ?? height }
  const fullWidth = Math.round(
    parseFloat(getComputedStyle(view.scrollDOM).getPropertyValue('--ed-full')) || measured.width,
  )
  const request = layout.fullWidth ? { ...layout, width: fullWidth } : layout
  const size: SavedSize = {
    ...place,
    ...dimensions(request, measured, savedFor(sizes, block), table?.rules.length),
  }
  if (table) return size
  if (kind === 'view') {
    if (size.width) size.width = Math.max(narrowestView, size.width)
    if (board && (layout.height || layout.heightScale)) size.height = board.sized(size.height).height
    return size
  }
  // A picture takes one side. The other follows from it, once the picture is there.
  if (shaped)
    return request.width || request.widthScale
      ? { ...size, height: 0 }
      : { ...size, width: 0, fullWidth: false }
  if (!size.width) size.width = Math.round(measured.width)
  // The rows of a CSV file are as high as before in any width.
  const rows = tablePath.test(linkedFile(block.target ?? ''))
  if (!size.height && measured.width && !rows)
    size.height = Math.min(maximum, Math.round((measured.height * size.width) / measured.width))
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
    // From the start of the line, so that a row of pictures is there with all of them.
    const { from: line } = state.doc.lineAt(start)
    const region = { from: line, to: end, focused: false, ime: false, revealed: null, view: null }
    const matches: Rendered[] = []
    decorate(state, region, host, tree).ranges.between(start, end, (a, b, { spec }) => {
      if (spec.widget instanceof Rendered && a <= start && b >= end) matches.push(spec.widget)
    })
    const [block] = matches
    if (matches.length !== 1 || seen.has(block.from)) return false
    seen.add(block.from)
    const { kind } = block
    const table = kind === 'table' ? parseTable(block.source) : undefined
    const element = drawn.get(block.from)
    if ((kind === 'table' && !table) || !fits(block, element, layout)) return false
    updates.push({
      from: block.from,
      to: block.from + block.length,
      kind,
      size: newSize(view, sizes, block, element, layout, table),
    })
  }
  commitLayout(view, updates)
  return true
}
