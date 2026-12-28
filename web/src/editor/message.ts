import { indentLess, indentMore } from '@codemirror/commands'
import { indentUnit, syntaxHighlighting } from '@codemirror/language'
import { Prec, type Extension } from '@codemirror/state'
import { keymap, type Command } from '@codemirror/view'
import { classHighlighter } from '@lezer/highlight'
import { blankKeys } from './insert/blanks'
import { lineHints } from './preview/hints'
import { newLines } from './preview/newLine'
import { messagePreview } from './preview/preview'
import { composition } from './typing/composition'
import { typedSymbols } from './typing/conversion'
import { messageRules } from './typing/editingRules'
import { edgeTyping } from './typing/input'
import { inOwnBlock } from './typing/listIndent'
import { writingKeys } from './typing/writingKeys'
import type { EditorProps } from './types'

/** What a message shows of the app around it, and what it can do there. */
export type MessageProps = Pick<EditorProps, 'entries' | 'revealMarkup' | 'onLink'> & {
  /** The page that it is about. */
  doc: Pick<EditorProps['doc'], 'id' | 'path'>
}

// In a list Tab is for the items. Anywhere else but in code it leaves the field.
const inCode =
  (run: Command): Command =>
  (view) =>
    inOwnBlock(view.state) && run(view)

/**
 * Makes a message to the assistant look and behave like the text of a note while it is written.
 * Only text is drawn: HTML, pictures and embeds stay as they are typed, so that nothing loads from
 * a message that is not sent.
 * The text needs `markdownSupport`, a history and `filling` as well, which stay with it when the
 * field goes away.
 */
export const messageText = (props: () => MessageProps): Extension => [
  Prec.highest(
    keymap.of([
      blankKeys(() => true),
      ...writingKeys,
      { key: 'Tab', run: inCode(indentMore), shift: inCode(indentLess) },
    ]),
  ),
  edgeTyping,
  lineHints,
  newLines,
  typedSymbols,
  messageRules,
  // Nothing that a message draws asks for more than that.
  messagePreview(() => ({ ...props(), source: false }) as EditorProps),
  syntaxHighlighting(classHighlighter),
  indentUnit.of('  '),
  composition,
]
