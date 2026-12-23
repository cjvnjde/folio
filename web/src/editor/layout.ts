import { invertedEffects, isolateHistory } from '@codemirror/commands'
import { StateEffect } from '@codemirror/state'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import type { BlockLayout } from '../api'
import { maximum, type PreviewSizes, type SavedSize, type Size } from './resize'
import { tableSessions } from './tableSession'

type Update = Pick<SavedSize, 'from' | 'to' | 'kind'> & { before?: SavedSize; after?: SavedSize }
const resizeBlock = StateEffect.define<Update>({
  map(value, changes) {
    const from = changes.mapPos(value.from, 1),
      to = changes.mapPos(value.to, -1)
    return from < to ? { ...value, from, to } : undefined
  },
})
export const sizesFor = new WeakMap<EditorView, PreviewSizes>()

// Layout is local presentation. Record reversible effects in the same undo
// stack as typing without generating a note change or a sync revision.
export function layouts(sizes: PreviewSizes) {
  return [
    tableSessions,
    invertedEffects.of((tr) =>
      tr.effects.flatMap((effect) => {
        if (!effect.is(resizeBlock)) return []
        const { before, after, ...range } = effect.value
        return [resizeBlock.of({ ...range, before: after, after: before })]
      }),
    ),
    ViewPlugin.define((view) => {
      sizesFor.set(view, sizes)
      return {
        update({ transactions }) {
          let changed = false
          for (const tr of transactions) {
            if (tr.docChanged) sizes.map(tr.changes)
            for (const effect of tr.effects) {
              if (!effect.is(resizeBlock)) continue
              const { from, to, kind, after } = effect.value
              sizes.set(from, to, kind, after)
              changed = true
            }
          }
          if (changed) sizes.refresh()
        },
        destroy() {
          sizesFor.delete(view)
        },
      }
    }),
  ]
}

export function commitLayout(view: EditorView, changes: Update[]) {
  view.dispatch({
    effects: changes.map((edit) => resizeBlock.of(edit)),
    annotations: isolateHistory.of('full'),
    userEvent: 'input.layout',
  })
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
