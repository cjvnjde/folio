import { memo, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Collapsible } from '@base-ui/react/collapsible'
import { Menu } from '@base-ui/react/menu'
import { Check, Ellipsis, Link, RotateCcw, Trash2 } from 'lucide-react'
import type { Message, Thread } from '../../api'
import { errorMessage } from '../../lib/errors'
import { matches } from '../../markdown/passages'
import { copyText } from '../../ui/clipboard'
import { ConfirmDelete } from '../../ui/ConfirmDelete'
import { timing } from '../../ui/motion'
import { Popup } from '../../ui/Popup'
import { keyboardClosed } from '../../ui/typing'
import { pageAddress } from '../../vault/address'
import { moment } from '../../vault/dates'
import { CommentField } from './CommentField'
import { NotEdited } from '../answer/Edits'
import { Failure } from '../answer/Failure'
import { commentImage } from '../run/images'
import { Activity, Messages } from '../answer/Messages'
import { unavailable } from '../state/models'
import { answerId, failure, occupied } from '../state/pageState'
import { staysOpen } from '../state/staysOpen'
import { doing } from '../state/steps'
import { threadCaption, threadPreview } from './threadCaption'
import type { NoteSurface } from '../state/types'
import { useFollowLog } from '../answer/useFollowLog'
import { useHighlight } from '../message/useHighlight'

/** Who wrote a message, for a screen reader. The page tells by the weight of the text. */
const Author = memo(function Author({ author, at }: Pick<Message, 'author'> & Partial<Message>) {
  return (
    <span className="sr-only">
      {author === 'ai' ? 'Assistant' : 'You'}
      {at && ', '}
      {at && <time dateTime={at}>{moment(at)}</time>}
    </span>
  )
})

interface Props extends NoteSurface {
  thread: Thread
  /** The one thread that is open for reading and writing. */
  focused: boolean
  /** Whether the card is beside its passage, not in the panel of comments. */
  floating: boolean
  /** What the owner looks for in the panel. */
  needle: string
  select: (thread: Thread | null) => void
  reattach: (thread: Thread) => void
}

/**
 * A comment on a passage with its replies, or one that is not sent yet. In the panel it is a
 * row of two lines, and the rest shows once it is open.
 */
export function ThreadCard({
  thread,
  focused,
  floating,
  needle,
  book,
  page,
  doc,
  options,
  select,
  reattach,
}: Props) {
  const card = useRef<HTMLElement>(null)
  const input = useRef<HTMLElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const { id } = doc
  const key = thread.id
  const { vault, editor, onError } = options
  const { enabled } = options.preferences
  const text = page.drafts.inputs[key]?.text ?? ''
  const pending = page.pending?.threadId === key ? page.pending : undefined
  const asks = !pending && !!page.pending?.question
  const waits = pending ? '' : occupied(page)
  const has = (id?: string) => thread.messages.some((message) => message.id === id)
  // What was sent shows at once, before it is saved.
  const messages = pending && !has(pending.user.id) ? [...thread.messages, pending.user] : thread.messages
  const unsaved = !messages.length
  // The answer is in the comment before the server knows what became of it.
  const aiPending = enabled && pending?.ai && !has(answerId(pending)) ? pending : undefined
  const failed = enabled ? failure(page, key) : undefined
  const error = page.errors[key]
  const missed = enabled ? page.missed[key] : undefined
  // The assistant changes the note first and then attaches the comment to the new text.
  const attached = !!pending || (thread.status !== 'detached' && matches(doc.text, thread))
  const last = messages.at(-1)
  const caption = threadCaption(thread)
  const preview = useMemo(() => threadPreview(thread, needle), [thread, needle])
  const resolved = thread.status === 'resolved'
  const folds = {
    open: page.unfolded,
    toggle: (answer: string, open: boolean) => book.unfold(id, answer, open),
  }
  const locked = !!pending || busy
  const writable = focused && attached && !resolved
  // What is open in the panel stays there until it has folded.
  const whole = focused || !floating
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
    takeFocus()
    if (floating) return
    // It grows, and the one that was open before gets smaller.
    const row = card.current!
    const observer = new ResizeObserver(() => row.scrollIntoView({ block: 'nearest' }))
    observer.observe(row)
    const grown = window.setTimeout(() => observer.disconnect(), 2 * timing.duration)
    return () => {
      window.clearTimeout(grown)
      observer.disconnect()
    }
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

  const state = resolved ? 'Resolved · ' : attached ? '' : 'Unattached · '
  const quote = state ? 'ai-quote is-loose' : 'ai-quote'
  const tools = !unsaved && (focused || floating) && (
    <div className="ai-thread-tools">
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
    </div>
  )
  const conversation = (
    <>
      <div className="ai-thread-log" ref={log}>
        {messages.map((message, at) => {
          const own = message.author === 'user'
          // Also while it is closed, or the answer would move when it opens.
          const activity = enabled ? page.did[message.id] : undefined
          return (
            <div
              key={message.id}
              className={`ai-thread-message${own ? ' is-own' : ''}`}
              title={own ? moment(message.at) : undefined}
            >
              <Author author={message.author} at={message.at} />
              <Messages
                items={[{ ...message, activity }]}
                since={messages[at - 1]?.at}
                folds={folds}
                edits={whole && enabled ? page.edits : undefined}
                doc={doc}
                options={options}
              />
            </div>
          )
        })}
        {unsaved && !attached && <div className="ai-thread-message">Draft · {text}</div>}
        {aiPending && (
          <div className="ai-thread-message">
            {aiPending.stream && <Author author="ai" />}
            <Activity pending={aiPending} folds={folds} doc={doc} options={options} />
          </div>
        )}
        {whole && missed && !pending && (
          <NotEdited
            reuse={() => {
              if (!attached || resolved) return onError('Reattach or reopen the passage first.')
              book.reuse(id, missed, key)
              input.current?.focus()
            }}
          />
        )}
        {!pending && (
          <Failure {...{ failed, error, waits }} goOn={(run) => void book.goOn(id, run)}>
            {whole && enabled && last?.author === 'user' && (
              <button onClick={() => book.reuse(id, last, key)}>Reuse message</button>
            )}
          </Failure>
        )}
      </div>
      {whole && !attached && !resolved && !pending && (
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
      {whole && attached && !resolved && (
        <>
          <CommentField
            {...{ book, doc, options, card, input, focused }}
            thread={key}
            label={unsaved ? 'Comment' : 'Reply'}
            placeholder={unsaved ? 'Add a comment…' : 'Reply…'}
            text={pending ? '' : text}
            asks={enabled && !commentOnly}
            readOnly={locked}
            pending={aiPending}
            sendDisabled={!!page.pending}
            sendLabel={waits || (unsaved ? 'Post comment' : 'Send reply')}
            send={() => void book.comment(id, { thread, image: image?.file, commentOnly: !!commentOnly })}
          />
          {asks && text && (
            <div className="ai-hint" role="status">
              The assistant waits for your answer in {page.pending?.threadId ? 'another comment' : 'the chat'}
              . You can send this after it.
            </div>
          )}
          {commentOnly && text && <div className="ai-hint">Comment only · {commentOnly}</div>}
        </>
      )}
    </>
  )
  const failedWith = !pending && (error || failed?.error)

  return (
    <article
      ref={card}
      className={`ai-card${focused ? ' is-active' : ''}${unsaved ? ' is-draft' : ''}`}
      aria-label={unsaved ? 'New comment' : 'Passage discussion'}
      // Safari gives the focus to this when a button in it is clicked. In the panel, the button
      // of the row is there for the keyboard.
      tabIndex={focused || !floating ? -1 : 0}
      onBlur={(event) => {
        const card = event.currentTarget
        if (!focused || event.relatedTarget || event.target !== input.current) return
        // The focus can also go to another window, or into an embedded page of
        // an answer. That shows only once the browser has moved it.
        window.setTimeout(() => {
          const focus = document.activeElement
          if (!card.isConnected || !document.hasFocus() || card.contains(focus)) return
          if (!focus || !staysOpen(focus)) select(null)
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
      {floating ? (
        <>
          {!unsaved && (
            <header className="ai-thread-header">
              {attached && focused ? (
                <button
                  className={quote}
                  title="Jump to passage"
                  onClick={() => editor.current?.jump(thread.from, thread.to)}
                >
                  {caption}
                </button>
              ) : (
                <span className={quote} title={caption}>
                  {state + caption}
                </span>
              )}
              {tools}
            </header>
          )}
          {conversation}
        </>
      ) : (
        <Collapsible.Root open={focused} onOpenChange={(open) => select(open ? thread : null)}>
          <header>
            <Collapsible.Trigger className="ai-thread-row">
              <span className={quote} title={caption}>
                {state + caption}
              </span>
              {!focused && !unsaved && (
                <small>
                  {messages.length}
                  <span className="sr-only">{messages.length === 1 ? ' message' : ' messages'}</span>
                </small>
              )}
              <span className="ai-thread-preview" aria-hidden={focused}>
                <span className={aiPending ? 'ai-activity' : failedWith ? 'is-failed' : undefined}>
                  {aiPending ? doing(aiPending) : failedWith || (unsaved ? `Draft · ${text}` : preview)}
                </span>
              </span>
            </Collapsible.Trigger>
            {tools}
          </header>
          <Collapsible.Panel
            className={({ transitionStatus: at }) =>
              at === 'starting' || at === 'ending' ? 'ai-thread-panel is-folding' : 'ai-thread-panel'
            }
          >
            <div>{conversation}</div>
          </Collapsible.Panel>
        </Collapsible.Root>
      )}
    </article>
  )
}
