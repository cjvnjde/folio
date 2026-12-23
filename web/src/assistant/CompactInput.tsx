import type { RefObject } from 'react'
import { Send } from '../ui/Send'
import { TextInput } from '../ui/TextInput'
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
}: Props) {
  const canSend = !readOnly && !sendDisabled && !!value.trim()
  return (
    <div className="ai-controls ai-compact">
      <TextInput
        expandable
        inputRef={inputRef}
        aria-label={label}
        placeholder={placeholder}
        value={value}
        readOnly={readOnly}
        send={() => {
          if (canSend) onSend()
        }}
        onChange={(event) => onChange(event.target.value)}
      />
      <Send
        label={sendLabel}
        stop={pending && (() => pending.controller.abort())}
        disabled={!canSend}
        send={onSend}
      />
    </div>
  )
}
