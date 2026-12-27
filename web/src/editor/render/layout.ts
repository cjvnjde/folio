import { invertedEffects, isolateHistory } from '@codemirror/commands'
import { EditorState, StateEffect, Transaction } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import type { BlockLayout } from '../../api'
import {
  follow,
  maximum,
  sameSize,
  type BlockSize,
  type PreviewSizes,
  type SavedSize,
  type Size,
} from '../parts/resize'
import { tableSessions } from '../tables/tableSession'
import { stopsFor } from './stops'
import type { Span } from '../text/textChanges'

/** A block and its new size, or nothing for its own one. */
interface Resize extends Span {
  kind: string
  size?: BlockSize
}
/** Resizes a block, alone or together with an edit of its Markdown. */
export const resizeBlock = StateEffect.define<Resize>({ map: follow })
const resizes = ({ effects }: Transaction) =>
  effects.flatMap((effect) => (effect.is(resizeBlock) ? effect.value : []))

export const sizesFor = new WeakMap<EditorView, PreviewSizes>()

/** Whether some of a block is on the screen. */
function inView(view: EditorView, { from }: Span) {
  const { top, bottom } = view.lineBlockAt(from)
  const page = view.scrollDOM.getBoundingClientRect()
  return view.documentTop + bottom > page.top && view.documentTop + top < page.bottom
}

// Layout is no part of the text. Record reversible effects in the same undo
// stack as typing without generating a note change or a sync revision.
export function layouts(sizes: PreviewSizes) {
  let view: EditorView
  return [
    tableSessions,
    // What undo gives back is the size that a block has until then.
    invertedEffects.of((tr) => {
      const { changes } = tr
      const before = resizes(tr).flatMap(({ from, to, kind }) => {
        const start = changes.invertedDesc.mapPos(from, -1),
          end = changes.invertedDesc.mapPos(to, 1)
        return start < end ? { from: start, to: end, kind, size: sizes.get(start, kind, end) } : []
      })
      const lost = sizes.lost(changes).map(({ from, to, kind, ...size }) => ({ from, to, kind, size }))
      return [...before, ...lost].map((one) => resizeBlock.of(one))
    }),
    // It also puts the caret back, which can be far away. Only a size that comes back out of
    // sight moves the page.
    EditorState.transactionExtender.of((tr) => {
      const [first] = resizes(tr)
      if (!first || tr.docChanged || !(tr.isUserEvent('undo') || tr.isUserEvent('redo'))) return null
      const stays = resizes(tr).some((block) => inView(view, block))
      return {
        effects: stays ? view.scrollSnapshot() : EditorView.scrollIntoView(first.from, { y: 'center' }),
      }
    }),
    ViewPlugin.define((editor) => {
      view = editor
      sizesFor.set(view, sizes)
      return {
        // A block that an edit draws looks for its size after this.
        update({ transactions }) {
          for (const tr of transactions) {
            if (tr.docChanged) sizes.map(tr.changes, tr.newDoc)
            for (const { from, to, kind, size } of resizes(tr)) sizes.set(from, to, kind, size)
          }
        },
        destroy() {
          sizesFor.delete(view)
        },
      }
    }),
    // The page is up to date only now. After an edit, an element can show another block with
    // the same Markdown, which has a size of its own.
    EditorView.updateListener.of(({ docChanged, transactions }) => {
      if (docChanged || transactions.some((tr) => resizes(tr).length)) sizes.refresh()
    }),
  ]
}

/**
 * Where a drag of a block holds: at parts of the width of the text, and at the widths of other
 * pictures and views.
 */
export function widthStops(view: EditorView, frame: HTMLElement, { from, to }: Span) {
  const { contentDOM, state } = view
  const others = [...contentDOM.querySelectorAll('.fr-frame:not(:has(.fr-strip, .fr-note)) .fr-picture')]
  // Of what is out of sight, only a width that was chosen is known.
  const chosen = sizesFor.get(view)?.within({ from: 0, to: state.doc.length }) ?? []
  return stopsFor(contentDOM.clientWidth, [
    ...others.filter((one) => !frame.contains(one)).map((one) => one.getBoundingClientRect().width),
    ...chosen
      .filter(
        ({ kind, width, fullWidth, ...one }) =>
          /^(?:embed|view)$/.test(kind) && !fullWidth && width && (one.to <= from || one.from >= to),
      )
      .map(({ width }) => width),
  ])
}

/**
 * Lets what moves from a part of the note keep its sizes. Goes with the edit that moves it.
 * `map` tells where a position goes.
 */
export function moveSizes(view: EditorView, part: Span, map: (pos: number) => number) {
  return (sizesFor.get(view)?.within(part) ?? []).map(({ from, to, kind, ...size }) =>
    resizeBlock.of({ from: map(from), to: map(to), kind, size }),
  )
}

/**
 * Resizes blocks as one step to undo. A key that is held goes on with the step that it began.
 * Tells whether anything changed.
 */
export function commitLayout(view: EditorView, blocks: Resize[], held = false) {
  const sizes = sizesFor.get(view)
  const changed = blocks.filter(({ from, to, kind, size }) => !sameSize(sizes?.get(from, kind, to), size))
  if (!changed.length) return false
  view.dispatch({
    effects: changed.map((block) => resizeBlock.of(block)),
    annotations: held ? Transaction.addToHistory.of(false) : isolateHistory.of('full'),
    userEvent: 'input.layout',
  })
  return true
}

export function dimensions(layout: BlockLayout, measured: Size, previous?: SavedSize, count = 0) {
  const { width, height, widthScale, heightScale, equalColumns, columnWidths } = layout
  const axis = (
    size: number | undefined,
    scale: number | undefined,
    current: number,
    prior: number,
    minimum: number,
  ) => {
    if (size === undefined && scale === undefined) return prior
    const value = size ?? Math.round(current * scale!)
    if (!Number.isInteger(value) || value < minimum || value > maximum)
      throw new Error('Choose a smaller size or open the block first.')
    return value
  }
  const w = axis(width, widthScale, measured.width, previous?.width ?? 0, 48)
  const h = axis(height, heightScale, measured.height, previous?.height ?? 0, 32)
  let columns = columnWidths ?? previous?.columns
  if (equalColumns) columns = Array(count).fill(Math.max(64, Math.floor((w || measured.width) / count)))
  else if (w && !columnWidths && columns && (width || widthScale)) {
    const total = columns.reduce((sum, n) => sum + n, 0)
    columns = columns.map((n) => Math.max(64, Math.round((n * w) / total)))
  }
  if (
    (equalColumns || columns) &&
    (!count || columns?.length !== count || columns.some((n) => !Number.isInteger(n) || n < 64 || n > 4096))
  )
    throw new Error('Use one width per table column, between 64 and 4096 pixels.')
  const fullWidth = layout.fullWidth || (!width && !widthScale && previous?.fullWidth)
  return { width: w, height: h, columns, ...(fullWidth && { fullWidth: true }) }
}
