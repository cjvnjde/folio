import { useRef } from 'react'
import { MessageCircle } from 'lucide-react'
import { useSmoothWidth } from '../ui/useSmoothWidth'
import { chatPending, isUnread, type PageState } from './state/pageState'
import { doing, stepOf } from './state/steps'
import { Doing, Step } from './answer/Work'

/** The minimized chat. While the assistant works, it is as wide as the words that say so. */
export function ChatBubble({ page, open }: { page: PageState; open: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  const pending = chatPending(page)
  useSmoothWidth(button, pending ? `${doing(pending)} ${stepOf(pending)?.step}` : '')
  return (
    <button
      className={pending ? 'ai-bubble is-working' : 'ai-bubble'}
      ref={button}
      aria-label="Show chat"
      title="Show chat"
      onClick={open}
    >
      {pending ? (
        <>
          <Doing pending={pending} />
          <Step pending={pending} />
        </>
      ) : (
        isUnread(page) && <span className="ai-unread" role="status" aria-label="New answer" />
      )}
      <MessageCircle size={18} />
    </button>
  )
}
