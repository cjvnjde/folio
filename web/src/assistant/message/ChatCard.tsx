import { useEffect, useState } from 'react'
import { getChat, getConversations, getRuns, type ChatInfo } from '../../api'
import { titleOf } from '../../chats/title'
import { excerpt } from '../../markdown/plain'
import { moment } from '../../vault/dates'

/** What another chat is about: its name, and how the latest answer in it starts. */
export function ChatCard({ id, documentId, title }: Pick<ChatInfo, 'id' | 'documentId' | 'title'>) {
  const [chat, setChat] = useState<{ title: string; answer?: string; about: string }>()
  useEffect(() => {
    const ends = new AbortController()
    const { signal } = ends
    async function load() {
      const [chats, runs] = await Promise.all([
        documentId ? getConversations(documentId, signal) : getChat(id, signal).then((chat) => [chat]),
        getRuns(signal),
      ])
      const works = runs.some((run) => run.conversationId === id && !run.threadId && !run.error)
      const found = chats.find((chat) => chat.id === id)
      const last = found?.messages.findLast(({ author }) => author === 'ai')
      if (signal.aborted) return
      setChat({
        title: found?.title || titleOf(found?.messages[0]?.text) || title,
        answer: last && excerpt(last.text),
        about: last
          ? works
            ? 'Still working. This is the latest finished answer.'
            : `Latest answer, ${moment(last.at)}`
          : works
            ? 'Working on the first answer'
            : 'This chat is gone',
      })
    }
    // The name alone is still a useful preview.
    load().catch(() => {})
    return () => ends.abort()
  }, [id, documentId, title])
  return (
    <>
      <strong>{chat?.title ?? title}</strong>
      {chat?.answer && <span className="ai-chat-words">{chat.answer}</span>}
      {chat && <small>{chat.about}</small>}
    </>
  )
}
