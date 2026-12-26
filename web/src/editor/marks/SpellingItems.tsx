import { useEffect, useState } from 'react'
import { ContextMenu } from '@base-ui/react/context-menu'
import { isolateHistory } from '@codemirror/commands'
import type { EditorView } from '@codemirror/view'
import { BookMinus, BookPlus } from 'lucide-react'
import type { SpellChecker } from '../../spelling/spellChecker'
import type { CheckedWord } from './spelling'

interface Props {
  word: CheckedWord
  /** Whether a table shows it. The caret stays out of that, or its Markdown would show. */
  inTable: boolean
  checker: SpellChecker
  view: () => EditorView
}

function Corrections({ word, inTable, checker, view }: Props) {
  const { from, to, text } = word
  const [suggestions, setSuggestions] = useState(() => checker.suggested(text))
  useEffect(() => {
    let gone = false
    void checker.suggest(text).then((found) => gone || setSuggestions(found))
    return () => {
      gone = true
    }
  }, [checker, text])
  function correct(insert: string) {
    // Another device can have changed the note while the menu was open.
    if (view().state.sliceDoc(from, to) !== text) return
    view().dispatch({
      changes: { from, to, insert },
      selection: inTable ? undefined : { anchor: from + insert.length },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.replace',
    })
  }
  if (!suggestions?.length)
    return (
      <ContextMenu.Item className="correction" disabled>
        {suggestions ? 'No suggestions' : 'Looking it up…'}
      </ContextMenu.Item>
    )
  return suggestions.map((suggestion) => (
    <ContextMenu.Item key={suggestion} className="correction" onClick={() => correct(suggestion)}>
      {suggestion}
    </ContextMenu.Item>
  ))
}

/** What the menu has for a word that is wrong, or that the owner added to the dictionary. */
export function SpellingItems(props: Props) {
  const { word, checker } = props
  const { own } = word
  return (
    <>
      {own === undefined ? (
        <>
          <Corrections {...props} />
          <ContextMenu.Item onClick={() => checker.own.add(word.text)}>
            <BookPlus /> Add to dictionary
          </ContextMenu.Item>
        </>
      ) : (
        <ContextMenu.Item onClick={() => checker.own.remove(own)}>
          <BookMinus /> Remove from dictionary
        </ContextMenu.Item>
      )}
      <ContextMenu.Separator />
    </>
  )
}
