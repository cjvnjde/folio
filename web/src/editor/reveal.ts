import { StateEffect } from '@codemirror/state'

// Positions in a transaction refer to the document after its changes.
export const revealBlock = StateEffect.define<number | null>({
  map: (pos, changes) => (pos === null ? null : changes.mapPos(pos, 1)),
})

// The app changed how the note is shown, such as its mode or theme.
export const redraw = StateEffect.define<null>()
