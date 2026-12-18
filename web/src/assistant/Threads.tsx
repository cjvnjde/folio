import { useLayoutEffect, useRef } from 'react'
import { Check, ChevronRight, RotateCcw, X } from 'lucide-react'
import type { Thread } from '../types'
import { errorMessage, unavailable, type Mode } from './book'
import { matches } from './changes'
import { Activity, Changes, Messages, TextInput, type Surface } from './feedback'

export type Filter = Thread['status']
interface Props extends Surface {
  active: string | null
  filter: Filter
  filterBy: (value: Filter) => void
  select: (thread: Thread | null) => void
  reattach: (thread: Thread) => void
  floating: boolean
  close: () => void
}

const labels = { open: 'Open', resolved: 'Resolved', detached: 'Detached' }
const modes: Mode[] = ['comment', 'ask', 'edit']

function Card({
  thread,
  book,
  page,
  doc,
  options,
  floating,
  close,
  select,
  reattach,
  filterBy,
}: Props & { thread: Thread }) {
  const ref = useRef<HTMLElement>(null)
  const { id } = doc
  const key = thread.id
  const { vault, editor, session } = options
  const unsaved = !thread.messages.length
  const draft = page.drafts.inputs[key] ?? { text: '', mode: 'comment' }
  const { mode, text } = draft
  const ask = mode !== 'comment'
  const pending = page.pending?.threadId === key ? page.pending : undefined
  const error = page.errors[key]
  const change = page.changes[key]
  const disabled = ask && unavailable(options)
  const attached = thread.status !== 'detached' && matches(doc.text, thread)
  const submit = () => {
    if (!disabled && !page.pending && text.trim()) void book.submit(doc, thread, thread)
  }
  const last = thread.messages.at(-1)
  const updateStatus = async () => {
    const status = thread.status === 'open' ? 'resolved' : 'open'
    try {
      await vault.thread({ ...thread, status, updatedAt: new Date().toISOString() })
      filterBy(status)
      if (status === 'resolved') select(null)
    } catch (reason) {
      options.onError(errorMessage(reason))
    }
  }
  useLayoutEffect(() => {
    const card = ref.current!
    card.scrollIntoView({ block: 'nearest' })
    if (unsaved) card.querySelector('textarea')?.focus({ preventScroll: true })
  }, [key])
  const actions = {
    comment: unsaved ? 'Comment' : 'Reply',
    ask: 'Ask AI',
    edit: unsaved ? 'Edit selection' : 'Apply with AI',
  }
  return (
    <article ref={ref} className="ai-card" aria-label={unsaved ? 'New comment' : 'Passage discussion'}>
      <div className="row ai-thread-heading">
        <strong>{unsaved ? 'New thread' : labels[thread.status]}</strong>
        {!unsaved && attached && (
          <button className="row" disabled={!!pending} onClick={updateStatus}>
            {thread.status === 'resolved' ? (
              <>
                <RotateCcw size={13} /> Reopen
              </>
            ) : (
              <>
                <Check size={14} /> Resolve
              </>
            )}
          </button>
        )}
        <button
          className="icon"
          aria-label="Close thread"
          title="Close thread"
          onClick={() => (floating ? close() : select(null))}
        >
          <X size={15} />
        </button>
      </div>
      <button
        className="ai-quote"
        disabled={!attached}
        title={attached ? 'Jump to passage' : 'Original quote'}
        onClick={() => {
          editor.current?.jump(thread.from, thread.to)
          if (window.matchMedia('(max-width: 760px)').matches) options.hideComments()
        }}
      >
        {thread.visible || thread.quote}
      </button>
      <Messages items={thread.messages} doc={doc} options={options} />
      {change && (
        <Changes
          id={id}
          target={key}
          book={book}
          change={change}
          recalculate={() => {
            if (!attached || thread.status !== 'open')
              return options.onError('Reattach or reopen the passage first.')
            book.input(id, key, { mode: 'edit', text: change.prompt })
            ref.current?.querySelector('textarea')?.focus()
          }}
        />
      )}
      {pending && <Activity pending={pending} />}
      {error && (
        <p className="ai-warning" role="alert">
          {error}
        </p>
      )}
      {!!error && !pending && last?.author === 'user' && (
        <button onClick={() => book.input(id, key, { mode: 'ask', text: last.text })}>
          Reuse message
        </button>
      )}
      {!attached && (
        <div className="ai-reattach">
          <p>The original passage can’t be located.</p>
          <button className="primary" onClick={() => reattach(thread)}>
            Reattach
          </button>
        </div>
      )}
      {!pending && attached && thread.status === 'open' && (
        <div className="ai-reply">
          <div role="group" aria-label="Message type" className="ai-mode row">
            {modes.map((value) => (
              <button
                key={value}
                aria-pressed={mode === value}
                onClick={() => {
                  book.input(id, key, { ...draft, mode: value })
                  ref.current?.querySelector('textarea')?.focus()
                }}
              >
                {actions[value]}
              </button>
            ))}
          </div>
          <TextInput
            aria-label={actions[mode]}
            placeholder={
              mode === 'edit'
                ? 'Describe the change…'
                : ask
                  ? 'Ask about this passage…'
                  : 'Write a private comment…'
            }
            value={text}
            send={submit}
            onChange={(event) => book.input(id, key, { ...draft, text: event.target.value })}
          />
          <div className="ai-hint">
            {disabled ||
              (ask
                ? `Sends passage and thread to ${session.ai.model}${mode === 'edit' ? (options.preview ? ' · Preview first' : ' · Applies directly') : ''}`
                : 'Private · Not sent to AI')}
          </div>
          <div className="row ai-post">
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
            <button
              className="primary"
              disabled={!!page.pending || !!disabled || !text.trim()}
              onClick={submit}
            >
              {ask ? 'Send to AI' : actions.comment}
            </button>
          </div>
        </div>
      )}
    </article>
  )
}

export function Threads(props: Props) {
  const { active, filter, filterBy, select, floating, doc, page, close } = props
  const drafts = page.drafts.unsaved
  const threads = (doc.threads ?? []).filter((t) => t.id !== drafts?.id)
  if (drafts) threads.push(drafts)
  const visible = threads
    .filter((t) => t.status === filter)
    .sort((a, b) => a.from - b.from || a.to - b.to)
  const selected = threads.find((t) => t.id === active)
  return (
    <div
      className="ai-threads"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          close()
        }
      }}
    >
      {floating ? (
        selected && <Card key={selected.id} thread={selected} {...props} />
      ) : (
        <>
          <div className="ai-filters row" role="group" aria-label="Filter comments">
            {(['open', 'resolved', 'detached'] as const).map((value) => (
              <button
                key={value}
                aria-pressed={filter === value}
                onClick={() => {
                  select(null)
                  filterBy(value)
                }}
              >
                {labels[value]} <span>{threads.filter((t) => t.status === value).length}</span>
              </button>
            ))}
          </div>
          {!visible.length && (
            <p className="ai-empty muted">
              {filter === 'open'
                ? 'Select text to start a private comment or ask AI.'
                : `No ${filter} threads.`}
            </p>
          )}
          {visible.map((thread) =>
            thread.id === active ? (
              <Card key={thread.id} thread={thread} {...props} />
            ) : (
              <button className="ai-summary" key={thread.id} onClick={() => select(thread)}>
                <span className="row">
                  <span className="ai-quote">{thread.visible || thread.quote}</span>
                  <ChevronRight size={14} />
                </span>
                <span>
                  {page.pending?.threadId === thread.id
                    ? 'Working…'
                    : page.drafts.inputs[thread.id]
                      ? 'Draft'
                      : thread.messages.at(-1)?.text}
                </span>
              </button>
            ),
          )}
        </>
      )}
    </div>
  )
}
