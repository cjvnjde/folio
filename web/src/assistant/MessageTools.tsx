import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, Pencil, RotateCw } from 'lucide-react'
import type { ChatMessage, ProposedEdit } from '../api'
import { copyText } from '../ui/clipboard'
import { TextInput } from '../ui/TextInput'
import { ShowEdits } from './Edits'
import { SavePrompt } from './SavePrompt'
import type { AssistantProps } from './types'
import type { Versions } from './versions'

/** What can be done with the messages of a chat. */
export interface ChatActions {
  versions: Map<string, Versions>
  /** Shows the version of the chat that ends with this question. */
  show: (question: string) => void
  /** Answers the question before this answer once more. Not while an answer is on its way. */
  again?: (answer: ChatMessage) => void
  /** Sends a question with another text. */
  change?: (question: ChatMessage, text: string) => void
  /** The question that is being changed, with its new text. */
  editing?: { id: string; text: string }
  edit: (editing?: { id: string; text: string }) => void
  onMenu: (open: boolean) => void
}

function CopyButton({ text, onError }: { text: string; onError: (message: string) => void }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const name = copied ? 'Copied' : 'Copy'
  return (
    <button
      aria-label={name}
      title={name}
      onClick={async () => {
        if (!(await copyText(text, onError))) return
        setCopied(true)
        window.clearTimeout(timer.current)
        timer.current = window.setTimeout(() => setCopied(false), 1500)
      }}
    >
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}

/** The icons under a message. */
export function MessageTools({
  message,
  edits,
  options,
  actions,
}: {
  message: ChatMessage
  edits?: ProposedEdit[]
  options: AssistantProps
  actions: ChatActions
}) {
  const { again, change, edit, onMenu, show } = actions
  const versions = actions.versions.get(message.id)
  const mine = message.author === 'user'
  return (
    <div className="ai-tools" role="group" aria-label="Message actions">
      {versions && (
        <span className="ai-versions">
          <button
            aria-label="Previous version"
            title="Previous version"
            disabled={!versions.at}
            onClick={() => show(versions.ends[versions.at - 1])}
          >
            <ChevronLeft size={15} />
          </button>
          {versions.at + 1} of {versions.ends.length}
          <button
            aria-label="Next version"
            title="Next version"
            disabled={versions.at === versions.ends.length - 1}
            onClick={() => show(versions.ends[versions.at + 1])}
          >
            <ChevronRight size={15} />
          </button>
        </span>
      )}
      <CopyButton text={message.text} onError={options.onError} />
      {mine && change && (
        <button
          aria-label="Edit message"
          title="Edit message"
          onClick={() => edit({ id: message.id, text: message.text })}
        >
          <Pencil size={15} />
        </button>
      )}
      {mine && <SavePrompt {...{ message, options, onMenu }} />}
      {!mine && again && (
        <button aria-label="Try again" title="Try again" onClick={() => again(message)}>
          <RotateCw size={15} />
        </button>
      )}
      {edits && <ShowEdits edits={edits} align="start" onMenu={onMenu} />}
    </div>
  )
}

/** The field in place of a sent message that is being changed. */
export function EditMessage({ message, actions }: { message: ChatMessage; actions: ChatActions }) {
  const { editing, edit, change } = actions
  const text = editing!.text
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const field = ref.current!
    field.focus({ preventScroll: true })
    field.setSelectionRange(field.value.length, field.value.length)
    field.scrollIntoView({ block: 'nearest' })
  }, [])
  const same = text.trim() === message.text.trim()
  const send = () => text.trim() && !same && change?.(message, text)
  return (
    <div
      className="ai-editing"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        edit()
      }}
    >
      <TextInput
        inputRef={ref}
        aria-label="Edit message"
        value={text}
        send={send}
        onChange={(event) => edit({ id: message.id, text: event.target.value })}
      />
      <div className="ai-editing-actions">
        <button onClick={() => edit()}>Cancel</button>
        <button className="primary" disabled={!change || !text.trim() || same} onClick={send}>
          Send
        </button>
      </div>
    </div>
  )
}
