import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { MessageSquarePlus, MessageSquareText, Search } from 'lucide-react'
import type { Thread } from '../../api'
import { folded } from '../../lib/text'
import type { SourceRange } from '../../markdown/passages'
import { forInputMethod } from '../../ui/inputMethod'
import { PanelHeader } from '../../ui/PanelHeader'
import { ThreadCard } from './ThreadCard'
import type { NoteSurface } from '../state/types'
import { useReferencePreview } from '../message/useReferencePreview'
import { useStackedCards } from './useStackedCards'

interface Props extends NoteSurface {
  active: string | null
  floating: boolean
  /** Starts a comment on a passage. */
  comment: (selection: SourceRange) => void
  select: (thread: Thread | null) => void
  reattach: (thread: Thread) => void
  close: () => void
}

/** The comments of a note, beside their passages or in the panel of comments. */
export function Threads({
  book,
  page,
  doc,
  options,
  active,
  floating,
  comment,
  select,
  reattach,
  close,
}: Props) {
  const host = useRef<HTMLDivElement>(null)
  const reference = useReferencePreview(host, options.vault, doc.id, doc)
  const drafts = page.drafts.comments
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const needle = folded(query.trim())
  const passage = options.selection
  const searchButton = useRef<HTMLButtonElement>(null)
  function toggleSearch() {
    setQuery('')
    setSearching(!searching)
  }
  const answered = page.running.flatMap(({ threadId = [] }) => threadId).join(' ')
  const threads = useMemo(() => {
    const items = (doc.threads ?? []).filter(
      (thread) =>
        thread.status === 'open' ||
        thread.id === active ||
        answered.split(' ').includes(thread.id) ||
        (!floating && (needle || thread.status === 'detached')),
    )
    for (const draft of drafts) {
      if ((!floating || draft.id === active) && !items.some((t) => t.id === draft.id)) items.push(draft)
    }
    return items
      .filter(
        (thread) =>
          !needle ||
          folded(thread.quote).includes(needle) ||
          thread.messages.some((m) => folded(m.text).includes(needle)) ||
          folded(page.drafts.inputs[thread.id]?.text ?? '').includes(needle),
      )
      .sort((a, b) => a.from - b.from || a.to - b.to)
  }, [doc.threads, drafts, floating, active, answered, needle, page.drafts.inputs])

  useLayoutEffect(() => {
    if (active && !floating) {
      setSearching(false)
      setQuery('')
    }
  }, [active, floating])

  useStackedCards(host, options.editor, doc.text, threads, floating ? active : undefined)

  const add = (
    <button
      className="ai-add-comment"
      title={passage ? 'Add comment' : 'Select a passage to comment'}
      disabled={!passage}
      onClick={() => passage && comment(passage)}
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
              ref={searchButton}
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
                if (event.key === 'Escape' && !forInputMethod(event)) {
                  event.preventDefault()
                  flushSync(toggleSearch)
                  searchButton.current?.focus()
                }
              }}
            />
          )}
        </>
      )}
      <div
        ref={host}
        className={`ai-threads${floating ? ' ai-margin' : ''}`}
        {...reference.events}
        onClick={(event) => {
          const file = (event.target as Element).closest<HTMLElement>('button.ai-mention')
          if (file) {
            file.focus({ preventScroll: true })
            reference.show(file)
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || forInputMethod(event)) return
          const target = event.target instanceof Element ? event.target : null
          const chip = target?.closest<HTMLElement>('button.ai-mention')
          if (chip) {
            event.preventDefault()
            event.stopPropagation()
            reference.hide()
            chip
              .closest('.ai-comment-field, .ai-thread')
              ?.querySelector<HTMLElement>('[role="textbox"]')
              ?.focus()
            return
          }
          event.preventDefault()
          close()
        }}
      >
        {reference.card}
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
          <ThreadCard
            {...{ book, page, doc, options, thread, floating, needle, select, reattach }}
            key={thread.id}
            focused={thread.id === active}
          />
        ))}
      </div>
    </>
  )
}
