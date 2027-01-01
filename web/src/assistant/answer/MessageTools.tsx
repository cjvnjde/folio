import { Check, ChevronLeft, ChevronRight, Copy, Pencil, RotateCw } from 'lucide-react'
import type { ChatMessage } from '../../api'
import { copyText } from '../../ui/clipboard'
import { useDone } from '../../ui/useDone'
import type { Written } from '../message/drafts'
import type { Book } from '../run/book'
import type { Editing } from '../state/pageState'
import type { AssistantProps } from '../state/types'
import type { Versions } from '../state/versions'

/** What can be done with the messages of a chat. */
export interface ChatActions {
  book: Book
  versions: Map<string, Versions>
  /** Shows the version of the chat that ends with this question, for a click on this arrow. */
  show: (question: string, arrow: HTMLElement) => void
  /** Answers the question before this answer once more. */
  again?: (answer: ChatMessage) => void
  /** Sends a question in other words. */
  change?: (question: ChatMessage, written: Written) => void
  /** The question that is being changed. */
  editing?: Editing
  edit: (editing?: Editing) => void
  onMenu: (open: boolean) => void
}

function CopyButton({ text, onError }: { text: string; onError: (message: string) => void }) {
  const [copied, showCopied] = useDone()
  const name = copied ? 'Copied' : 'Copy'
  return (
    <button
      aria-label={name}
      title={name}
      onClick={async () => {
        if (await copyText(text, onError)) showCopied()
      }}
    >
      {copied ? <Check size={15} /> : <Copy size={15} />}
    </button>
  )
}

/** The arrows between the versions of a message, if there are several. */
function VersionArrows({ message, actions: { versions, show } }: { message: string; actions: ChatActions }) {
  const known = versions.get(message)
  if (!known) return null
  const { at, ends } = known
  return (
    <span className="ai-versions">
      <button
        aria-label="Previous version"
        title="Previous version"
        disabled={!at}
        onClick={(event) => show(ends[at - 1], event.currentTarget)}
      >
        <ChevronLeft size={15} />
      </button>
      {at + 1} of {ends.length}
      <button
        aria-label="Next version"
        title="Next version"
        disabled={at === ends.length - 1}
        onClick={(event) => show(ends[at + 1], event.currentTarget)}
      >
        <ChevronRight size={15} />
      </button>
    </span>
  )
}

/** The way from an answer that is on its way, or that failed, to the other answers to the same message. */
export function OpenAnswer({ answer, actions }: { answer: string; actions: ChatActions }) {
  if (!actions.versions.has(answer)) return null
  return (
    <div className="ai-tools" role="group" aria-label="Message actions">
      <VersionArrows message={answer} actions={actions} />
    </div>
  )
}

/** The icons under a message. */
export function MessageTools({
  message,
  options,
  actions,
}: {
  message: ChatMessage
  options: AssistantProps
  actions: ChatActions
}) {
  const { again, change, edit } = actions
  const mine = message.author === 'user'
  return (
    <div className="ai-tools" role="group" aria-label="Message actions">
      <VersionArrows message={message.id} actions={actions} />
      <CopyButton text={message.text} onError={options.onError} />
      {mine && change && (
        <button
          aria-label="Edit message"
          title="Edit message"
          onClick={() => edit({ id: message.id, text: message.text, passages: message.passages })}
        >
          <Pencil size={15} />
        </button>
      )}
      {!mine && again && (
        <button aria-label="Try again" title="Try again" onClick={() => again(message)}>
          <RotateCw size={15} />
        </button>
      )}
    </div>
  )
}
