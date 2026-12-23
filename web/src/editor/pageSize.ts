import type { EditorView } from '@codemirror/view'

// The height of the bar that floats over the top of the note.
export const barSpace = (view: EditorView) =>
  parseFloat(getComputedStyle(view.dom).getPropertyValue('--bar-space')) || 0
