import type { Extension } from '@codemirror/state'
import { calloutTitles } from '../marks/calloutEdits'
import { dictatedMarks } from '../marks/dictatedMark'
import { afterBlock } from './afterBlock'
import { blockEdges, separateBlocks } from './edges'
import { equations } from '../equations/equation'
import { typesEarly } from '../equations/equationWidget'
import { footnoteDeletes } from '../marks/footnotes'
import { formatKeys } from './format'
import { headerEdges } from './headerEdges'
import { besideBlocks, galleryEdits, pastedLines } from './input'
import { literalTyping } from './literal'

// What keeps an ordinary edit in Live Preview from breaking the Markdown that it
// hides. These are transaction filters, and the last one sees an edit first. A message to the
// assistant leaves out those for what it doesn't draw.
const rules = (message: boolean): Extension => [
  // Not a filter: some of them ask it whether the caret is after a block.
  afterBlock,
  // Escapes characters that would turn typed text into markup.
  literalTyping,
  // Adds a blank line where Markdown would merge two blocks.
  separateBlocks,
  // Keeps the title of a callout on its line, beside a hidden marker.
  message ? [] : calloutTitles,
  // Deletes the text of a footnote with its number.
  message ? [] : footnoteDeletes,
  // Puts the text on the right side of hidden marks, and keeps the marks in pairs.
  formatKeys,
  // Keeps text off the line of a picture or another drawn block.
  besideBlocks,
  // Keeps pasted lines in the quote or the list item they are put in.
  pastedLines,
  // Deletes one picture of a gallery and not all of them.
  message ? [] : galleryEdits,
  // Stops an edit that would join text to a block or cut off one of its fences.
  blockEdges,
  // Keeps text out of the YAML header.
  message ? [] : headerEdges,
  // Keeps an open equation whole.
  message ? [] : [equations, typesEarly],
  // Keeps the microphone after dictated text at its end.
  message ? [] : dictatedMarks,
]
export const editingRules = rules(false)
export const messageRules = rules(true)
/** For a cell of a table, which has no blocks but can have equations. */
export const cellRules: Extension = [literalTyping, formatKeys, equations, typesEarly]
