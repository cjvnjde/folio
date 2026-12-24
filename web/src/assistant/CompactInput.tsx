import { useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Send } from '../ui/Send'
import { TextInput } from '../ui/TextInput'
import { keyboardClosed } from '../ui/typing'
import { useStableCallback } from '../ui/useStableCallback'
import { Dictating, MicButton } from '../voice/Dictating'
import { useDictation, type Dictation } from '../voice/dictation'
import { spaced } from '../voice/placing'
import { animateHeight } from './animateHeight'
import type { Pending } from './pageState'

interface Props {
  label: string
  placeholder: string
  value: string
  onChange: (text: string) => void
  onSend: () => void
  sendLabel: string
  sendDisabled: boolean
  readOnly: boolean
  /** The answer on its way, which the button stops. */
  pending?: Pending
  inputRef: RefObject<HTMLTextAreaElement | null>
  dictation: Dictation
  /** The name of the field for what is said into it. */
  field: string
  /** Whether it can be filled by talking. */
  dictates: boolean
  /** Keeps words that come once the field is gone. */
  onSaid: (words: string) => void
}

/** The field for a comment or a reply. */
export function CompactInput({
  label,
  placeholder,
  value,
  onChange,
  onSend,
  sendLabel,
  sendDisabled,
  readOnly,
  pending,
  inputRef,
  dictation,
  field,
  dictates,
  onSaid,
}: Props) {
  const root = useRef<HTMLDivElement>(null)
  const speech = useDictation(dictation, field, (words, sends) => {
    const input = inputRef.current!
    const { selectionStart, selectionEnd } = input
    const before = value.slice(0, selectionStart)
    const text = before + spaced(before, words, value.slice(selectionEnd))
    flushSync(() => onChange(text + value.slice(selectionEnd)))
    const caret = text.trimEnd().length
    input.setSelectionRange(caret, caret)
    if (sends) sendNow()
    else back()
  })
  // A phone gets its keyboard back only for who wants to type.
  function back() {
    if (!keyboardClosed()) inputRef.current!.focus({ preventScroll: true })
  }
  const open = !readOnly && !sendDisabled
  const canSend = open && (speech ? speech.phase === 'recording' : !!value.trim())
  function send() {
    if (!canSend) return
    if (speech) dictation.stop(field, true)
    else onSend()
  }
  const sendNow = useStableCallback(send)
  return (
    <div ref={root} className="ai-controls ai-compact" data-speaking={speech && (value ? 'below' : 'alone')}>
      <TextInput
        expandable
        inputRef={inputRef}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        readOnly={readOnly}
        send={send}
        onChange={(event) => onChange(event.target.value)}
      />
      {speech ? (
        <Dictating
          {...{ dictation, field, speech }}
          cancel={() => {
            animateHeight(root.current, () => dictation.cancel(field))
            back()
          }}
        />
      ) : (
        dictates && (
          <MicButton
            disabled={readOnly}
            start={() => animateHeight(root.current, () => void dictation.start(field, onSaid))}
          />
        )
      )}
      <Send
        label={sendLabel}
        stop={pending && (() => pending.controller.abort())}
        disabled={!canSend}
        send={send}
      />
    </div>
  )
}
