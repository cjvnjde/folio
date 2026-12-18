import { StateEffect } from '@codemirror/state'

// Positions in a transaction refer to the document after its changes.
export const revealBlock = StateEffect.define<number | null>({
  map: (pos, changes) => (pos === null ? null : changes.mapPos(pos, 1)),
})
