import { StateEffect } from '@codemirror/state'
import type { Span } from './textChanges'

// Positions in a transaction refer to the document after its changes.
export const revealBlock = StateEffect.define<number | null>({
  map: (pos, changes) => (pos === null ? null : changes.mapPos(pos, 1)),
})

// Opens a dynamic view or a diagram for editing, or closes it.
export const setView = StateEffect.define<Span | null>({
  map: (span, changes) => span && { from: changes.mapPos(span.from, 1), to: changes.mapPos(span.to, -1) },
})

// The app changed how the note is shown, such as its mode or theme.
export const redraw = StateEffect.define()
