import { useEffect, useRef, useState } from 'react'
import { FileText, MessageCircle, Pencil, Search, Trash2 } from 'lucide-react'
import { getChats, renameChat, type ChatInfo } from '../api'
import { errorMessage } from '../lib/errors'
import { Marked, wordPattern } from '../navigation/Marked'
import type { Vault } from '../sync/types'
import { Modal } from '../ui/Modal'
import { useStableCallback } from '../ui/useStableCallback'
import { day } from '../vault/dates'
import { noteName } from '../vault/paths'
import { ChatName } from './ChatName'
import '../navigation/navigation.css'
import './chats.css'

const page = 60

/** All chats, also those of notes: to find one, to open it, to rename and to delete it. */
export function ChatsDialog({
  vault,
  open,
  remove,
  close,
}: {
  vault: Vault
  open: (chat: ChatInfo) => void
  /** Deletes it for good. */
  remove: (chat: ChatInfo) => Promise<void>
  close: () => void
}) {
  const [query, setQuery] = useState('')
  const [chats, setChats] = useState<ChatInfo[]>()
  const [more, setMore] = useState(false)
  const [error, setError] = useState('')
  const [changing, change] = useState<{ id: string; what: 'name' | 'delete' }>()
  const [size, setSize] = useState(page)
  const asking = useRef<AbortController>(undefined)
  const search = query.trim()

  const ask = useStableCallback(async () => {
    asking.current?.abort()
    const { signal } = (asking.current = new AbortController())
    try {
      const found = await getChats({ search, limit: size }, signal)
      if (signal.aborted) return
      setChats(found.chats)
      setMore(!!found.more)
      setError('')
    } catch (reason) {
      if (!signal.aborted) setError(errorMessage(reason))
    }
  })
  const typed = useRef(false)
  useEffect(() => {
    // Not for every letter, but at once when the dialog opens.
    const timer = window.setTimeout(() => void ask(), typed.current ? 150 : 0)
    typed.current = true
    return () => window.clearTimeout(timer)
  }, [ask, search, size])
  const { watch } = vault
  useEffect(() => watch('chats', () => void ask()), [ask, watch])
  useEffect(() => () => asking.current?.abort(), [])

  async function attempt(work: () => Promise<void>) {
    setError('')
    try {
      await work()
      await ask()
    } catch (reason) {
      setError(errorMessage(reason))
      throw reason
    }
  }
  const names = new Map(vault.entries.map(({ id, path }) => [id, noteName(path)]))
  const pattern = search ? wordPattern(search) : undefined
  return (
    <Modal title="Chats" close={close} size="list">
      <div className="fn-query">
        <Search size={17} />
        <input
          data-focus
          aria-label="Search chats"
          autoComplete="off"
          spellCheck={false}
          placeholder="Search chats…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setSize(page)
          }}
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="fn-results">
        {chats?.length === 0 && (
          <p className="fn-empty" role="status">
            {search ? 'No matches' : 'No chats yet'}
          </p>
        )}
        {chats?.map((chat) => {
          const { id, title, documentId, at, excerpt } = chat
          const note = documentId && names.get(documentId)
          const what = changing?.id === id ? changing.what : undefined
          if (what === 'delete')
            return (
              <div key={id} className="fn-result" role="group" aria-label={`Delete ${title}`}>
                <div>
                  <strong>Delete this chat for good?</strong>
                  <small className="chat-line">{title}</small>
                </div>
                <button type="button" autoFocus onClick={() => change(undefined)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="chat-delete"
                  onClick={() => {
                    change(undefined)
                    void attempt(() => remove(chat)).catch(() => {})
                  }}
                >
                  Delete
                </button>
              </div>
            )
          return (
            <div key={id} className="fn-result chat-row">
              {what === 'name' ? (
                <ChatName
                  title={title}
                  save={(name) => attempt(() => renameChat(id, name))}
                  close={() => change(undefined)}
                />
              ) : (
                <button type="button" className="chat-open" onClick={() => open(chat)}>
                  {/* Whether it belongs to a note. */}
                  {note ? <FileText size={17} /> : <MessageCircle size={17} />}
                  <div>
                    <strong className="chat-line">
                      <Marked text={title} pattern={pattern} />
                    </strong>
                    <small className="chat-line">
                      {note && (
                        <>
                          <Marked text={note} pattern={pattern} /> ·{' '}
                        </>
                      )}
                      <time dateTime={at} title={new Date(at).toLocaleString()}>
                        {day(at)}
                      </time>
                      {chat.running && ' · Working…'}
                    </small>
                    {excerpt && (
                      <span>
                        <Marked text={excerpt} pattern={pattern} />
                      </span>
                    )}
                  </div>
                </button>
              )}
              {!what && (
                <div className="chat-tools">
                  <button
                    type="button"
                    className="icon"
                    title="Rename"
                    aria-label={`Rename ${title}`}
                    onClick={() => change({ id, what: 'name' })}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon"
                    title="Delete"
                    aria-label={`Delete ${title}`}
                    onClick={() => change({ id, what: 'delete' })}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              )}
            </div>
          )
        })}
        {more && (
          <button type="button" className="chat-more" onClick={() => setSize(size + page)}>
            Show more
          </button>
        )}
      </div>
    </Modal>
  )
}
