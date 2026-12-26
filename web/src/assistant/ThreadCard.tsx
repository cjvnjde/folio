import { memo, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Check, Ellipsis, Link, RotateCcw, Sparkles, Trash2, UserRound } from 'lucide-react'
import type { Message, Thread } from '../api'
import { errorMessage } from '../lib/errors'
import { matches } from '../markdown/passages'
import { copyText } from '../ui/clipboard'
import { ConfirmDelete } from '../ui/ConfirmDelete'
import { Popup } from '../ui/Popup'
import { keyboardClosed } from '../ui/typing'
import { pageAddress } from '../vault/address'
import { moment } from '../vault/dates'
import { CompactInput } from './CompactInput'
import { NotEdited } from './Edits'
import { Failure } from './Failure'
import { commentImage } from './images'
import { Activity, Messages } from './Messages'
import { dictates, unavailable } from './models'
import { failure } from './pageState'
import { threadCaption } from './threadCaption'
import type { NoteSurface } from './types'
import { useFollowLog } from './useFollowLog'
import { useHighlight } from './useHighlight'

const Author = memo(function Author({ message: { author, at } }: { message: Message }) {
  const ai = author === 'ai'
  return (
    <>
      <span className={`ai-avatar${ai ? ' is-ai' : ''}`}>
        {ai ? <Sparkles size={13} /> : <UserRound size={13} />}
      </span>
      <strong>{ai ? 'Assistant' : 'You'}</strong>
      <time dateTime={at} title={new Date(at).toLocaleString()}>
        {moment(at)}
      </time>
    </>
  )
})

interface Props extends NoteSurface {
  thread: Thread
  /** The one thread that is open for reading and writing. */
  focused: boolean
  /** Whether the card is beside its passage, not in the panel of comments. */
  floating: boolean
  select: (thread: Thread | null) => void
  reattach: (thread: Thread) => void
}

/** A comment on a passage with its replies, or one that is not sent yet. */
export function ThreadCard({ thread, focused, floating, book, page, doc, options, select, reattach }: Props) {
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const { id } = doc
  const key = thread.id
  const { vault, editor, onError } = options
  const { enabled } = options.preferences
  const unsaved = !thread.messages.length
  const text = page.drafts.inputs[key]?.text ?? ''
  const pending = page.pending?.threadId === key ? page.pending : undefined
  const asks = !pending && !!page.pending?.question
  const aiPending = enabled && pending?.ai ? pending : undefined
  const failed = enabled ? failure(page, key) : undefined
  const error = page.errors[key]
  const missed = enabled ? page.missed[key] : undefined
  const attached = thread.status !== 'detached' && matches(doc.text, thread)
  const last = thread.messages.at(-1)
  const caption = threadCaption(thread)
  const resolved = thread.status === 'resolved'
  const locked = !!pending || busy
  const writable = focused && attached && !resolved
  const { entries } = vault
  const image = useMemo(
    () => (writable && enabled ? commentImage(thread.quote, doc.path, entries) : undefined),
    [writable, enabled, thread.quote, doc.path, entries],
  )
  // Why the assistant will not answer a comment, which can still be saved.
  const commentOnly =
    enabled &&
    (unavailable(options) ? 'AI unavailable' : image && !image.file && 'AI unavailable for this image')
  const takeFocus = useEffectEvent(() => {
    if (unsaved || !keyboardClosed()) input.current?.focus({ preventScroll: true })
  })
  useLayoutEffect(() => {
    if (!focused) return
    if (!floating) log.current?.closest('.ai-card')?.scrollIntoView({ block: 'nearest' })
    takeFocus()
  }, [floating, focused])
  useFollowLog(log, focused ? key : null, pending, last?.id)
  // A comment only gets its own mark once it is sent.
  useHighlight(editor, unsaved && focused && attached ? thread : null, doc.text)

  // Locks the card while the saved thread changes.
  async function run(change: () => Promise<void>) {
    setBusy(true)
    try {
      await change()
    } catch (reason) {
      onError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }
  async function toggleResolved() {
    const status = !resolved ? 'resolved' : attached ? 'open' : 'detached'
    await vault.thread({ ...thread, status, updatedAt: new Date().toISOString() })
    if (!resolved) select(null)
  }
  async function remove() {
    await vault.deleteThread(thread)
    book.discard(id, key)
    book.setMissed(id, key)
    select(null)
  }
  async function copyLink() {
    const address = `${location.origin}${pageAddress(doc, vault.entries)}`
    await copyText(`${address}#comment-${encodeURIComponent(key)}`, onError, 'Link copied')
  }

  return (
    <article
      className={`ai-card${focused ? ' is-active' : ''}${unsaved ? ' is-draft' : ''}`}
      aria-label={unsaved ? 'New comment' : 'Passage discussion'}
      tabIndex={focused ? -1 : 0}
      onBlur={(event) => {
        const card = event.currentTarget
        if (!focused || event.relatedTarget || event.target !== input.current) return
        // The focus can also go to another window, or into an embedded page of
        // an answer. That shows only once the browser has moved it.
        window.setTimeout(() => {
          if (card.isConnected && document.hasFocus() && !card.contains(document.activeElement)) select(null)
        })
      }}
      onClick={(event) => {
        if (!focused && !(event.target as Element).closest('button, a, [role="menuitem"]')) select(thread)
      }}
      onKeyDown={(event) => {
        if (
          !focused &&
          event.target === event.currentTarget &&
          (event.key === 'Enter' || event.key === ' ')
        ) {
          event.preventDefault()
          select(thread)
        }
      }}
    >
      {!unsaved && (
        <header className="ai-thread-header">
          {!attached ? (
            <span className="ai-quote" title={caption}>
              Unattached · {caption}
            </span>
          ) : (
            <button
              className="ai-quote"
              title="Jump to passage"
              onClick={() => {
                editor.current?.jump(thread.from, thread.to)
                if (window.matchMedia('(max-width: 760px)').matches) options.hideComments()
              }}
            >
              {caption}
            </button>
          )}
          <button
            title={resolved ? 'Reopen' : 'Resolve'}
            aria-label={resolved ? 'Reopen' : 'Resolve'}
            disabled={locked}
            onClick={() => void run(toggleResolved)}
          >
            {resolved ? <RotateCcw size={15} /> : <Check size={16} />}
          </button>
          <Popup label="Comment actions" trigger={<Ellipsis size={16} />}>
            <Menu.Item onClick={copyLink}>
              <Link size={15} /> Copy link
            </Menu.Item>
            <Menu.Item className="danger" disabled={locked} onClick={() => setDeleting(true)}>
              <Trash2 size={15} /> Delete thread
            </Menu.Item>
          </Popup>
          {deleting && (
            <ConfirmDelete title="Delete this thread?" remove={remove} close={() => setDeleting(false)}>
              The comment and its replies are deleted for good. The note stays as it is.
            </ConfirmDelete>
          )}
        </header>
      )}
      <div className="ai-thread-log" ref={log}>
        {thread.messages.map((message) => (
          <div key={message.id} className="ai-thread-message">
            <div className="ai-author">
              <Author message={message} />
            </div>
            <Messages
              items={[message]}
              edits={focused && enabled ? page.edits : undefined}
              doc={doc}
              options={options}
            />
          </div>
        ))}
        {unsaved && !(focused && attached) && <div className="ai-thread-message">Draft · {text}</div>}
        {aiPending && <Activity pending={aiPending} />}
        {focused && missed && !pending && (
          <NotEdited
            reuse={() => {
              if (!attached || resolved) return onError('Reattach or reopen the passage first.')
              book.reuse(id, missed, key)
              input.current?.focus()
            }}
          />
        )}
        {!pending && (
          <Failure {...{ failed, error }} goOn={(run) => void book.goOn(id, run)}>
            {focused && enabled && last?.author === 'user' && (
              <button onClick={() => book.reuse(id, last, key)}>Reuse message</button>
            )}
          </Failure>
        )}
      </div>
      {focused && !attached && !resolved && !pending && (
        <div className="row">
          <button className="ai-reattach" disabled={locked} onClick={() => reattach(thread)}>
            Reattach to a passage
          </button>
          {unsaved && (
            <button
              onClick={() => {
                book.discard(id, key)
                select(null)
              }}
            >
              Discard
            </button>
          )}
        </div>
      )}
      {writable && (
        <CompactInput
          inputRef={input}
          label={unsaved ? 'Comment' : 'Reply'}
          placeholder={unsaved ? 'Add a comment…' : 'Reply…'}
          value={pending ? '' : text}
          readOnly={locked}
          pending={aiPending}
          sendDisabled={!!page.pending}
          sendLabel={
            page.pending && !pending
              ? asks
                ? 'Answer the assistant in the chat first'
                : 'The assistant still works on this note'
              : unsaved
                ? 'Post comment'
                : 'Send reply'
          }
          onSend={() => void book.comment(id, { thread, image: image?.file, commentOnly: !!commentOnly })}
          onChange={(value) => book.input(id, key, value)}
          dictation={book.dictation}
          field={key}
          dictates={dictates(options)}
          onSaid={(words) => book.said(id, words, key)}
        />
      )}
      {writable && asks && text && (
        <div className="ai-hint" role="status">
          The assistant waits for your answer in the chat. You can send this after it.
        </div>
      )}
      {writable && commentOnly && text && <div className="ai-hint">Comment only · {commentOnly}</div>}
    </article>
  )
}
