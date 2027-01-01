import { syntaxTree } from '@codemirror/language'
import type { Transaction } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { BlockLayout } from '../../api'
import { markdownSupport } from '../../markdown/grammar'
import { findAgain, matches } from '../../markdown/passages'
import { linkedFile, sheetPath, tablePath } from '../../vault/fileTypes'
import { buffer } from '../text/buffer'
import { decorate } from '../preview/decorate'
import { guessHeight } from './guessHeight'
import { commitLayout, dimensions, sizesFor } from './layout'
import { boardHeights, hasShape, heightOf, narrowestView, resizes, rowHeights, shapeOf } from './resizable'
import { maximum, type PreviewSizes, type SavedSize } from '../parts/resize'
import { parseTable, type TableModel } from '../tables/tableModel'
import type { EditorProps, LayoutEdit } from '../types'
import { readSettings } from '../views/viewSettings'
import { OtherNotes } from '../views/views'
import { Rendered } from '../preview/widgets'

// The size of a block that is not on screen, as far as it is known.
function expectedSize(
  view: EditorView,
  sizes: PreviewSizes,
  block: Rendered,
  saved?: SavedSize,
  table?: TableModel,
) {
  const guess = table ? table.rows.length * 40 : guessHeight(block)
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
  saved: SavedSize | undefined,
  host: HTMLElement | undefined,
  { widthScale, ...layout }: BlockLayout,
) {
  const frame = host?.querySelector<HTMLElement>('.fr-frame')
  const heights = frame && rowHeights(frame)
  const measured = { width: 0, height: heights?.shown ?? expectedSize(view, sizes, block, saved).height }
  const size = dimensions({ heightScale: widthScale, ...layout }, measured)
  return heights ? heights.sized(size.height) : size
}

// The size to save for a block, or nothing to go back to its own size.
function newSize(
  view: EditorView,
  sizes: PreviewSizes,
  block: Rendered,
  saved: SavedSize | undefined,
  host: HTMLElement | undefined,
  layout: BlockLayout,
  table?: TableModel,
): SavedSize | undefined {
  if (layout.reset) return
  const { from, kind } = block
  const place = { from, to: from + block.length, kind }
  if (kind === 'gallery') return { ...place, ...rowHeight(view, sizes, block, saved, host, layout) }
  const shaped = hasShape(block)
  const frame = host?.querySelector<HTMLElement>(table ? '.fr-grid' : '.fr-frame')
  const box = (shaped && frame && shapeOf(frame)) || frame
  const board = kind === 'view' && frame ? boardHeights(frame) : undefined
  const { width, height } = box?.getBoundingClientRect() ?? expectedSize(view, sizes, block, saved, table)
  const measured = { width, height: board?.shown ?? height }
  const fullWidth = Math.round(
    parseFloat(getComputedStyle(view.scrollDOM).getPropertyValue('--ed-full')) || measured.width,
  )
  const request = layout.fullWidth ? { ...layout, width: fullWidth } : layout
  const size: SavedSize = {
    ...place,
    ...dimensions(request, measured, saved, table?.rules.length),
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
  // The rows of a CSV file or a sheet are as high as before in any width.
  const file = linkedFile(block.target ?? '')
  const rows = tablePath.test(file) || sheetPath.test(file)
  if (!size.height && measured.width && !rows)
    size.height = Math.min(maximum, Math.round((measured.height * size.width) / measured.width))
  return size
}

// What is asked for one block in two steps. The later one counts for each side.
function together(first: BlockLayout | undefined, then: BlockLayout): BlockLayout {
  if (!first || first.reset || then.reset) return then
  const { fullWidth, width, widthScale, height, heightScale, equalColumns, columnWidths } = first
  return {
    ...(!then.fullWidth && !then.width && !then.widthScale && { fullWidth, width, widthScale }),
    ...(!then.height && !then.heightScale && { height, heightScale }),
    ...(!then.equalColumns && !then.columnWidths && { equalColumns, columnWidths }),
    ...then,
  }
}

/**
 * The blocks with these passages and their new sizes, or nothing when one of them can't have it.
 * With an edit that is not made yet, the passages are those of the text after it.
 */
export function resized(view: EditorView, props: EditorProps, edits: LayoutEdit[], edit?: Transaction) {
  // Resolve the provider's exact excerpt with the same parser and block
  // boundaries used by Live Preview, including blocks outside the viewport.
  const { state } = edit ?? view
  const source = state.field(buffer),
    sizes = sizesFor.get(view)
  if (!sizes || !edits.length || edits.length > 128) return
  // The sizes and the page are still those from before the edit.
  const undone = edit?.changes.invertedDesc
  const before = (pos: number, side: number) => undone?.mapPos(pos, side) ?? pos
  const now = (pos: number) => edit?.changes.mapPos(pos, 1) ?? pos
  const found = new Map<number, { block: Rendered; layout: BlockLayout }>()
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
      (element) => [now(view.posAtDOM(element)), element],
    ),
  )
  for (const { layout, ...passage } of edits) {
    // The owner can have typed since the assistant read the text.
    const here = findAgain(source.text, passage)
    if (!here.quote || !matches(source.text, here)) return
    const { from, to } = here
    const start = source.cm(from),
      end = source.cm(to)
    if (tree.length < end) tree = markdownSupport.language.parser.parse(state.doc.toString())
    // From the start of the line, so that a row of pictures is there with all of them.
    const { from: line } = state.doc.lineAt(start)
    const region = { from: line, to: end, focused: false, ime: false, revealed: null, view: null }
    const blocks: Rendered[] = []
    decorate(state, region, host, tree).ranges.between(start, end, (a, b, { spec }) => {
      if (spec.widget instanceof Rendered && a <= start && b >= end) blocks.push(spec.widget)
    })
    const [block] = blocks
    if (blocks.length !== 1) return
    found.set(block.from, { block, layout: together(found.get(block.from)?.layout, layout) })
  }
  const updates = []
  for (const { block, layout } of found.values()) {
    const { kind, from } = block
    const to = from + block.length
    const table = kind === 'table' ? parseTable(block.source) : undefined
    const element = drawn.get(from)
    if ((kind === 'table' && !table) || !fits(block, element, layout)) return
    const saved = sizes.get(before(from, -1), kind, before(to, 1))
    updates.push({ from, to, kind, size: newSize(view, sizes, block, saved, element, layout, table) })
  }
  return updates
}

/** Resizes the blocks with these passages as one step to undo. Tells whether all of them can have it. */
export function applyLayout(view: EditorView, props: EditorProps, edits: LayoutEdit[]) {
  const blocks = resized(view, props, edits)
  if (blocks) commitLayout(view, blocks)
  return !!blocks
}
