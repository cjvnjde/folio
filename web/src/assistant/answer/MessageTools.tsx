import { Check, ChevronLeft, ChevronRight, Copy, Pencil, RotateCw } from 'lucide-react'
import type { ChatMessage } from '../../api'
import { copyText } from '../../ui/clipboard'
import { useDone } from '../../ui/useDone'
import { SavePrompt } from '../field/SavePrompt'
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
  /** Answers the question before this answer once more. Not while an answer is on its way. */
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
            onClick={(event) => show(versions.ends[versions.at - 1], event.currentTarget)}
          >
            <ChevronLeft size={15} />
          </button>
          {versions.at + 1} of {versions.ends.length}
          <button
            aria-label="Next version"
            title="Next version"
            disabled={versions.at === versions.ends.length - 1}
            onClick={(event) => show(versions.ends[versions.at + 1], event.currentTarget)}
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
          onClick={() => edit({ id: message.id, text: message.text, passages: message.passages })}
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
    </div>
  )
}
