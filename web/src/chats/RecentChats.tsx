import { MessageCircle, MessagesSquare } from 'lucide-react'
import type { ChatInfo } from '../api'
import { Shelf } from '../navigation/Shelf'
import { indent } from '../navigation/TreeRow'

/** The last chats without a note, in the sidebar, and the way to all chats. */
export function RecentChats({
  chats,
  active,
  news,
  storageKey,
  open,
  showAll,
}: {
  chats: ChatInfo[]
  /** The chat on the page. */
  active: string
  /** Those that have something new to read or to answer. */
  news: string[]
  storageKey: string
  open: (chat: ChatInfo) => void
  showAll: () => void
}) {
  return (
    <Shelf title="Chats" label="Chats" items={chats} storageKey={storageKey} className="chat-shelf">
      {chats.map((chat) => (
        <li key={chat.id} data-id={chat.id}>
          <button
            className="fn-item"
            style={indent(1)}
            title={chat.title}
            aria-current={chat.id === active ? 'page' : undefined}
            onClick={() => open(chat)}
          >
            <span className="fn-glyph" aria-hidden="true">
              <MessageCircle size={16} />
            </span>
            <span className="fn-label">{chat.title}</span>
            {news.includes(chat.id) && chat.id !== active ? (
              <span className="chat-mark ai-unread" role="img" aria-label="New answer" />
            ) : (
              chat.running && <span className="chat-mark chat-running" role="img" aria-label="Working" />
            )}
          </button>
        </li>
      ))}
      <li data-id="all">
        <button className="fn-item chat-all" style={indent(1)} onClick={showAll}>
          <span className="fn-glyph" aria-hidden="true">
            <MessagesSquare size={16} />
          </span>
          <span className="fn-label">All chats</span>
        </button>
      </li>
    </Shelf>
  )
}
