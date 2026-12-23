import type { RefObject } from 'react'
import type { Pending } from './pageState'
import { Send } from '../ui/Send'
import { TextInput } from '../ui/TextInput'

interface Props {
  placeholder: string
  value: string
  onChange: (text: string) => void
  onSend: () => void
  onEscape?: () => void
  autoFocus?: boolean
  disabled?: boolean
  readOnly?: boolean
  sendLabel: string
  label?: string
  inputRef?: RefObject<HTMLTextAreaElement | null>
  pending?: Pending
  sendDisabled?: boolean
}

export function CompactInput({
  placeholder,
  value,
  onChange,
  onSend,
  onEscape,
  autoFocus,
  disabled,
  readOnly,
  sendLabel,
  label,
  inputRef,
  pending,
  sendDisabled,
}: Props) {
  const canSend = !disabled && !readOnly && !sendDisabled && !pending && !!value.trim()
  return (
    <div className="ai-controls ai-compact">
      <TextInput
        expandable
        inputRef={inputRef}
        aria-label={label ?? placeholder}
        placeholder={placeholder}
        value={value}
        autoFocus={autoFocus}
        disabled={disabled}
        readOnly={readOnly || !!pending}
        send={() => {
          if (canSend) onSend()
        }}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (onEscape && event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            onEscape()
          }
        }}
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
