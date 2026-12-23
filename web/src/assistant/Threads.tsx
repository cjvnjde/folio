import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Menu } from '@base-ui/react/menu'
import {
  Check,
  Ellipsis,
  Link,
  MessageSquarePlus,
  MessageSquareText,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  UserRound,
} from 'lucide-react'
import { pageAddress } from '../vault/address'
import { copyText } from '../ui/clipboard'
import { PanelHeader } from '../ui/PanelHeader'
import type { Message, Thread } from '../api'
import type { SourceRange } from '../markdown/passages'
import { keyboardClosed } from '../ui/typing'
import { unavailable } from './models'
import { errorMessage } from '../lib/errors'
import { imageTarget, isImageReference, isVideoReference } from '../editor/imageReference'
import { matches } from '../markdown/passages'
import { CompactInput } from './CompactInput'
import { ChangeSummary } from './ChangeSummary'
import { Activity, Messages } from './Messages'
import type { Surface } from './types'
import { useFollowLog } from './useFollowLog'
import { useHighlight } from './useHighlight'
import { Popup } from '../ui/Popup'

interface Props extends Surface {
  comment: (selection: SourceRange) => void
  active: string | null
  select: (thread: Thread | null) => void
  reattach: (thread: Thread) => void
  floating: boolean
  close: () => void
}

const Author = memo(function Author({ message }: { message?: Message }) {
  const ai = message?.author === 'ai'
  return (
    <>
      <span className={`ai-avatar${ai ? ' is-ai' : ''}`}>
        {ai ? <Sparkles size={13} /> : <UserRound size={13} />}
      </span>
      <strong>{ai ? 'Assistant' : 'You'}</strong>
      {message && (
        <time dateTime={message.at} title={new Date(message.at).toLocaleString()}>
          {new Date(message.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </time>
      )}
    </>
  )
})

function previewCaption(thread: Thread) {
  const text = thread.quote.trimStart()
  if (isVideoReference(text)) return 'Video'
  if (/^<img\b/i.test(text) || isImageReference(text)) return 'Image'
  if (/^[^\n]*\|[^\n]*\n\s*\|?\s*:?-+:?\s*\|/.test(text)) return 'Table'
  if (/^(?:`{3,}|~{3,})mermaid\b/i.test(text)) return 'Mermaid diagram'
  if (/^(?:(?:`{3,}|~{3,})html-embed\b|<iframe\b)/i.test(text)) return 'HTML preview'
  if (text.startsWith('$$')) return 'Equation'
  return thread.visible || thread.quote
}

function Card({
  thread,
  book,
  page,
  doc,
  options,
  floating,
  select,
  reattach,
  active,
}: Props & { thread: Thread }) {
  const input = useRef<HTMLTextAreaElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const { id } = doc
  const key = thread.id
  const focused = active === key
  const { vault, editor, onError } = options
  const unsaved = !thread.messages.length
  const text = page.drafts.inputs[key]?.text ?? ''
  const pending = page.pending?.threadId === key ? page.pending : undefined
  const aiPending = options.preferences.enabled && pending?.ai ? pending : undefined
  const error = page.errors[key]
  const change = options.preferences.enabled && page.changes[key]
  const attached = thread.status !== 'detached' && matches(doc.text, thread)
  const last = thread.messages.at(-1)
  const caption = previewCaption(thread)
  const resolved = thread.status === 'resolved'
  const locked = !!pending || busy
  const image = useMemo(
    () =>
      focused && attached && !resolved && options.preferences.enabled
        ? imageTarget(thread.quote, doc.path, vault.entries)?.entry
        : undefined,
    [focused, attached, resolved, options.preferences.enabled, thread.quote, doc.path, vault.entries],
  )
  const unsupportedImage = useMemo(
    () =>
      !image &&
      focused &&
      attached &&
      !resolved &&
      options.preferences.enabled &&
      isImageReference(thread.quote),
    [image, focused, attached, resolved, options.preferences.enabled, thread.quote],
  )
  const canDiscuss = !!(image?.hash && image.size <= 16 * 1024 ** 2 && !unavailable(options))
  useLayoutEffect(() => {
    if (!focused) return
    if (!floating) log.current?.closest('.ai-card')?.scrollIntoView({ block: 'nearest' })
    if (unsaved || !keyboardClosed()) input.current?.focus({ preventScroll: true })
  }, [key, floating, focused])
  useFollowLog(log, focused ? key : null, pending, last?.id)
  // A comment only gets its own mark once it is sent.
  useHighlight(editor, unsaved && focused && attached ? thread : null, doc.text)

  async function update(action: 'resolve' | 'delete') {
    setBusy(true)
    const updatedAt = new Date().toISOString()
    try {
      if (action === 'resolve') {
        await vault.thread({
          ...thread,
          status: resolved ? (attached ? 'open' : 'detached') : 'resolved',
          updatedAt,
        })
        if (!resolved) select(null)
      } else if (action === 'delete') {
        await vault.deleteThread(thread)
        book.discard(id, key)
        book.setChange(id, key)
        select(null)
      }
    } catch (reason) {
      onError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  async function copyLink() {
    const address = `${location.origin}${pageAddress(doc, vault.entries)}`
    await copyText(`${address}#comment-${encodeURIComponent(key)}`, onError)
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
            onClick={() => void update('resolve')}
          >
            {resolved ? <RotateCcw size={15} /> : <Check size={16} />}
          </button>
          <Popup label="Comment actions" trigger={<Ellipsis size={16} />} finalFocus={false}>
            <Menu.Item onClick={copyLink}>
              <Link size={15} /> Copy link
            </Menu.Item>
            <Menu.Item className="danger" disabled={locked} onClick={() => void update('delete')}>
              <Trash2 size={15} /> Delete thread
            </Menu.Item>
          </Popup>
        </header>
      )}
      <div className="ai-thread-log" ref={log}>
        {thread.messages.map((message) => (
          <div key={message.id} className="ai-thread-message">
            <div className="ai-author">
              <Author message={message} />
            </div>
            <Messages items={[message]} doc={doc} options={options} />
          </div>
        ))}
        {unsaved && !(focused && attached) && <div className="ai-thread-message">Draft · {text}</div>}
        {aiPending && <Activity pending={aiPending} />}
        {focused && change && !pending && (
          <ChangeSummary
            change={change}
            reuse={() => {
              if (!attached || resolved) return onError('Reattach or reopen the passage first.')
              book.input(id, key, change.prompt)
              input.current?.focus()
            }}
          />
        )}
        {error && (
          <div className="ai-warning" role="alert">
            {error}
            {focused && options.preferences.enabled && !pending && last?.author === 'user' && (
              <button onClick={() => book.input(id, key, last.text)}>Reuse message</button>
            )}
          </div>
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
      {text && (unsupportedImage || (image && !canDiscuss)) && options.session.ai.configured && (
        <div className="ai-hint">Comment only · AI unavailable for this image</div>
      )}
      {focused && attached && !resolved && (
        <CompactInput
          inputRef={input}
          label={unsaved ? 'Comment' : 'Reply'}
          placeholder={unsaved ? 'Add a comment…' : 'Reply…'}
          value={pending ? '' : text}
          readOnly={busy || !!pending}
          pending={aiPending}
          sendDisabled={!!page.pending}
          sendLabel={unsaved ? 'Post comment' : 'Send reply'}
          onSend={() => {
            void book.submit(doc, thread, {
              image: canDiscuss ? image : undefined,
              commentOnly: unsupportedImage || (!!image && !canDiscuss),
            })
          }}
          onChange={(value) => book.input(id, key, value)}
        />
      )}
      {focused &&
        !image &&
        !unsupportedImage &&
        options.preferences.enabled &&
        unavailable(options) &&
        text && <div className="ai-hint">Comment only · AI unavailable</div>}
    </article>
  )
}

export function Threads(props: Props) {
  const { active, floating, doc, page, close, options } = props
  const host = useRef<HTMLDivElement>(null)
  const drafts = page.drafts.comments
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const passage = options.selection
  function toggleSearch() {
    setQuery('')
    setSearching(!searching)
  }
  const threads = useMemo(() => {
    const items = (doc.threads ?? []).filter(
      (thread) =>
        thread.status === 'open' ||
        thread.id === active ||
        (!floating && (needle || thread.status === 'detached')),
    )
    for (const draft of drafts) {
      if ((!floating || draft.id === active) && !items.some((t) => t.id === draft.id)) items.push(draft)
    }
    return items
      .filter(
        (thread) =>
          !needle ||
          thread.quote.toLowerCase().includes(needle) ||
          thread.messages.some((m) => m.text.toLowerCase().includes(needle)) ||
          page.drafts.inputs[thread.id]?.text.toLowerCase().includes(needle),
      )
      .sort((a, b) => a.from - b.from || a.to - b.to)
  }, [doc.threads, drafts, floating, active, needle, page.drafts.inputs])

  useLayoutEffect(() => {
    if (active && !floating) {
      setSearching(false)
      setQuery('')
    }
  }, [active, floating])

  const stack = useCallback(() => {
    if (!floating) return
    const margin = host.current!
    const box = margin.getBoundingClientRect()
    const cards = threads.map((thread, index) => {
      const card = margin.children[index] as HTMLElement
      const y =
        thread.status === 'open' && thread.from <= doc.text.length
          ? options.editor.current?.coordsAt(thread.from)?.top
          : undefined
      return { card, y, height: card.offsetHeight }
    })
    let bottom = 0
    const selected = threads.findIndex((t) => t.id === active)
    const top =
      selected < 0
        ? Infinity
        : Math.max(0, Math.min((cards[selected].y ?? box.top) - box.top, box.height - cards[selected].height))
    for (const [index, { card, y, height }] of cards.entries()) {
      const start = index === selected ? top : Math.max(bottom, (y ?? 0) - box.top)
      const outside = y === undefined || y < box.top - height || start >= box.height
      const overlaps = index < selected && start + height + 8 > top
      card.style.visibility = index !== selected && (outside || overlaps) ? 'hidden' : ''
      if (!card.style.visibility) {
        card.style.top = `${start}px`
        bottom = start + height + 8
      }
    }
  }, [threads, active, floating, options.editor, doc.text.length])
  useLayoutEffect(stack, [stack, doc.text])
  useLayoutEffect(() => {
    if (!floating) return
    const margin = host.current!
    const observer = new ResizeObserver(stack)
    observer.observe(margin)
    for (const card of margin.children) observer.observe(card)
    const stop = options.editor.current?.watchLayout((motion) => {
      const cards = [...margin.children] as HTMLElement[]
      const { top } = margin.getBoundingClientRect()
      const before = cards.map((card) => (card.style.visibility ? null : card.getBoundingClientRect().top))
      stack()
      if (!motion) return
      // The cards keep pace with the text beside them.
      for (const [index, card] of cards.entries()) {
        if (card.style.visibility) continue
        const old = before[index]
        const from =
          old === null ? { opacity: 0 } : { transform: `translateY(${old - top - card.offsetTop}px)` }
        card.animate([from, {}], motion)
      }
    })
    return () => {
      stop?.()
      observer.disconnect()
    }
  }, [floating, stack, options.editor])

  const add = (
    <button
      className="ai-add-comment"
      title={passage ? 'Add comment' : 'Select a passage to comment'}
      disabled={!passage}
      onClick={() => passage && props.comment(passage)}
    >
      <MessageSquarePlus size={16} /> Add comment
    </button>
  )
  return (
    <>
      {!floating && (
        <>
          <PanelHeader title="Comments" close={close}>
            <button
              className="icon"
              title="Search comments"
              aria-label="Search comments"
              aria-expanded={searching}
              onClick={toggleSearch}
            >
              <Search />
            </button>
          </PanelHeader>
          {searching && (
            <input
              type="search"
              className="comments-search"
              autoFocus
              aria-label="Search all comments"
              placeholder="Search all comments…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  toggleSearch()
                }
              }}
            />
          )}
        </>
      )}
      <div
        ref={host}
        className={`ai-threads${floating ? ' ai-margin' : ''}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing) {
            event.preventDefault()
            close()
          }
        }}
      >
        {!floating &&
          (!threads.length ? (
            <div className="review-empty">
              {needle ? <Search size={23} /> : <MessageSquareText size={23} />}
              <strong>
                {needle
                  ? 'No matching comments'
                  : doc.threads.length
                    ? 'No open comments'
                    : 'No comments yet'}
              </strong>
              {!needle && add}
            </div>
          ) : (
            passage && !active && !needle && add
          ))}
        {threads.map((thread) => (
          <Card key={thread.id} thread={thread} {...props} />
        ))}
      </div>
    </>
  )
}
