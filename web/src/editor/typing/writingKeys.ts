import { deleteMarkupBackward } from '@codemirror/lang-markdown'
import type { StateCommand } from '@codemirror/state'
import { keymap, type KeyBinding } from '@codemirror/view'
import { parsedTo } from '../text/syntax'
import { enterAfter } from './afterBlock'
import { chooseLanguage, keepSymbols } from './conversion'
import { continueMarkdown } from './enter'
import { indentItems, outdentItems } from './listIndent'
import { deleteAbove, enterAbove } from './listMark'
import { breakCode, indentCode, joinCode, outdentCode } from './quotedCode'

// What Enter, Backspace and Tab do in lists, quotes and code, in a note and in a message.

/** Goes on with the list, the quote or the code. False where the next line is an ordinary one. */
export const continueBlock: StateCommand = (target) =>
  [chooseLanguage, enterAfter, enterAbove, breakCode, continueMarkdown].some((run) => run(target))

const deleteMarkup: StateCommand = (target) =>
  deleteMarkupBackward(parsedTo(target, target.state.selection.main.head))

export const writingKeys: KeyBinding[] = [
  { key: 'Enter', run: continueBlock, shift: enterAfter },
  { key: 'Backspace', run: keepSymbols },
  { key: 'Backspace', run: deleteAbove },
  { key: 'Backspace', run: joinCode },
  { key: 'Backspace', run: deleteMarkup },
  { key: 'Tab', run: indentItems, shift: outdentItems },
  { key: 'Tab', run: indentCode, shift: outdentCode },
]

/** What Backspace does with symbols that became formatting, in a cell of a table. */
export const symbolKeys = keymap.of([{ key: 'Backspace', run: keepSymbols }])
