import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowUp,
  ChevronDown,
  FileText,
  History,
  Paperclip,
  Plus,
  ScanText,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import type { Entry } from '../types'
import { conversation, unavailable } from './book'
import { Activity, Changes, Messages, TextInput, type Surface } from './feedback'

function contextFiles(entries: Entry[], id: string, included: string[], query: string) {
  const needle = query.toLowerCase()
  return entries.filter(
    (entry) =>
      entry.id !== id &&
      !entry.deleted &&
      !included.includes(entry.id) &&
      (entry.kind === 'note' ||
        (entry.kind === 'asset' &&
          entry.size <= 2 << 20 &&
          /\.(?:txt|csv|tsv|json|yaml|yml|xml|html|md|log|png|jpe?g|gif|webp)$/i.test(entry.path))) &&
      entry.path.toLowerCase().includes(needle),
  )
}

type Props = Surface & { expanded: boolean; expand: (value: boolean) => void; close: () => void }

export function Composer({ book, page, doc, options, expanded, expand, close }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [focus, setFocus] = useState(false)
  const [picker, setPicker] = useState<{ query: string; at?: number } | null>(null)
  const [cursor, setCursor] = useState(0)
  const { prompt } = page.drafts
  const { id } = doc
  const { vault, session, selection } = options
  const chat = conversation(page)
  const change = page.conversationId && page.changes[page.conversationId]
  const target = prompt.selection === undefined ? selection : prompt.selection
  const pending = !page.pending?.threadId ? page.pending : undefined
  const disabled = unavailable(options)
  const locked = !!pending || !!page.clearing
  const patch = (values: Partial<typeof prompt>) => book.prompt(id, values)
  const choices = picker ? contextFiles(vault.entries, id, prompt.contextIds, picker.query) : []
  const included = prompt.contextIds.map((key) => vault.entries.find((e) => e.id === key && !e.deleted))
  const missing = included.some((entry) => !entry)
  const focusInput = () => root.current?.querySelector('textarea')?.focus({ preventScroll: true })
  const send = () => {
    if (locked || page.pending || disabled || missing || !prompt.text.trim()) return
    follow.current = true
    setPicker(null)
    expand(true)
    void book.submit(doc, target)
  }
  function attach(file: Entry) {
    if (!picker || locked || prompt.contextIds.length >= 6) return
    const text =
      picker.at === undefined ? prompt.text : `${prompt.text.slice(0, picker.at)}@${file.path} `
    patch({ text, contextIds: [...prompt.contextIds, file.id] })
    setPicker(null)
    focusInput()
  }
  function keys(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      if (picker) {
        setPicker(null)
        focusInput()
      } else close()
      return
    }
    if (!picker) return
    if (!choices.length) {
      if (event.key === 'Enter' && !event.shiftKey) event.preventDefault()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const index = ((event.key === 'ArrowDown' ? 1 : -1) + choices.length + cursor) % choices.length
      setCursor(index)
      root.current?.querySelectorAll('.ai-files button')[index]?.scrollIntoView({ block: 'nearest' })
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      attach(choices[cursor] ?? choices[0])
    }
  }
  useLayoutEffect(() => {
    const element = root.current!
    const area = element.closest<HTMLElement>('.document-area')!
    const update = () => area.style.setProperty('--bottom-space', `${element.offsetHeight + 40}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      observer.disconnect()
      area.style.removeProperty('--bottom-space')
    }
  }, [])
  useLayoutEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight
  }, [expanded, page.conversationId, chat, pending, change, page.errors.page])

  return (
    <div
      ref={root}
      className={`ai-composer${expanded ? ' is-expanded' : ''}${prompt.text ? ' has-prompt' : ''}`}
      role="region"
      aria-label="Page assistant"
      onFocus={() => setFocus(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocus(false)
          setPicker(null)
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) keys(event)
      }}
    >
      {expanded && (
        <>
          <div className="ai-header row">
            <select
              aria-label="Page chat history"
              value={chat?.id ?? ''}
              disabled={locked}
              onChange={(event) => {
                follow.current = true
                book.set(id, {
                  conversationId: event.target.value,
                  errors: { ...page.errors, page: '' },
                })
              }}
            >
              {!chat && (
                <option disabled value="">
                  New conversation
                </option>
              )}
              {page.conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.messages[0]?.text.slice(0, 90)}
                </option>
              ))}
            </select>
            <button
              className="icon"
              title="New conversation"
              aria-label="New conversation"
              disabled={locked}
              onClick={() => {
                book.set(id, {
                  conversationId: crypto.randomUUID(),
                  errors: { ...page.errors, page: '' },
                })
                focusInput()
              }}
            >
              <Plus size={17} />
            </button>
            <button
              className="icon"
              title="Clear page chat history"
              aria-label="Clear page chat history"
              disabled={locked || !vault.online || !page.conversations.length}
              onClick={() => {
                if (window.confirm('Clear every conversation for this page? Comments will be kept.'))
                  void book.clear(id)
              }}
            >
              <Trash2 size={15} />
            </button>
            <button
              className="icon"
              title="Collapse history"
              aria-label="Collapse history"
              onClick={close}
            >
              <ChevronDown size={18} />
            </button>
          </div>
          <div
            className="ai-log"
            ref={log}
            onScroll={(event) => {
              const element = event.currentTarget
              follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 32
            }}
          >
            {page.historyError && (
              <div className="ai-warning" role="alert">
                History unavailable: {page.historyError}
              </div>
            )}
            {!chat && !pending && (
              <p className="muted">
                {page.loading
                  ? 'Loading history…'
                  : 'Ask about this page or switch to Edit. Add read-only context with @.'}
              </p>
            )}
            {chat && <Messages items={chat.messages} doc={doc} options={options} />}
            {change && (
              <Changes
                change={change}
                book={book}
                id={id}
                target={page.conversationId!}
                recalculate={() => {
                  if (change.selection && !selection)
                    return options.onError('Select the current passage to prepare this request again.')
                  patch({
                    text: change.prompt,
                    mode: 'edit',
                    selection: change.selection ? selection : null,
                    contextIds: change.contextIds,
                  })
                  focusInput()
                }}
              />
            )}
            {pending && <Activity pending={pending} />}
            {page.errors.page && (
              <div className="ai-warning" role="alert">
                {page.errors.page}
              </div>
            )}
          </div>
        </>
      )}
      {!expanded && change && change.state !== 'undone' && (
        <div className="ai-compact row">
          <span role="status">{change.state === 'applied' ? 'Changes applied' : 'Review changes'}</span>
          <button
            onClick={() => {
              follow.current = true
              expand(true)
            }}
          >
            Show changes
          </button>
          {change.state === 'applied' && (
            <button onClick={() => book.apply(id, page.conversationId!)}>Undo</button>
          )}
        </div>
      )}
      {picker && (
        <div className="ai-picker popover">
          {picker.at === undefined && (
            <input
              autoFocus
              aria-label="Search context files"
              placeholder="Find a note or attachment…"
              value={picker.query}
              onKeyDown={keys}
              onChange={(event) => {
                setCursor(0)
                setPicker({ query: event.target.value })
              }}
            />
          )}
          <div className="muted">Read-only context · up to 6 files</div>
          <div className="ai-files">
            {choices.map((entry, index) => (
              <button
                className={index === cursor ? 'is-active' : ''}
                key={entry.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => attach(entry)}
              >
                {entry.path}
              </button>
            ))}
            {!choices.length && (
              <p className="muted">No matching notes, text files or images (up to 2 MiB).</p>
            )}
          </div>
        </div>
      )}
      {(expanded || focus) && (
        <div className="ai-hint" role="status">
          {disabled ||
            (missing
              ? 'Remove unavailable files before sending.'
              : `${session.ai.model} · ${target ? 'Selection' : 'This page'}${prompt.contextIds.length ? ' + attached files' : ''}${prompt.mode === 'edit' ? (options.preview ? ' · Preview first' : ' · Applies directly') : ' · Read only'}`)}
        </div>
      )}
      {!!included.length && (
        <div className="ai-context row">
          {included.map((file, i) => (
            <button
              key={prompt.contextIds[i]}
              className="row"
              title={`Remove ${file?.path ?? 'missing file'}`}
              disabled={locked}
              onClick={() => patch({ contextIds: prompt.contextIds.filter((_, n) => n !== i) })}
            >
              <span>{file?.path ?? 'Unavailable'}</span>
              <X size={12} />
            </button>
          ))}
        </div>
      )}
      <div className="ai-controls row">
        <div className="ai-mode row" role="group" aria-label="Assistant mode">
          {(['ask', 'edit'] as const).map((mode) => (
            <button
              key={mode}
              disabled={locked}
              aria-pressed={prompt.mode === mode}
              onClick={() => {
                patch({ mode })
                focusInput()
              }}
            >
              {mode === 'ask' ? 'Ask' : 'Edit'}
            </button>
          ))}
        </div>
        {target ? (
          <button
            className="ai-scope selected row"
            disabled={locked}
            title={`Remove selection: ${target.quote.slice(0, 180)}`}
            aria-label="Remove selection and use whole page"
            onClick={() => patch({ selection: null })}
          >
            <ScanText size={14} />
            <span>Selection</span>
            <X size={12} />
          </button>
        ) : (
          <span className="ai-scope row" title="Whole page" aria-label="Whole page">
            <FileText size={14} />
            <span>Page</span>
          </span>
        )}
        <TextInput
          aria-label="Page prompt"
          placeholder={prompt.mode === 'ask' ? 'Ask about this page…' : 'Describe a change…'}
          readOnly={locked}
          value={prompt.text}
          onKeyDown={keys}
          send={send}
          onChange={(event) => {
            const text = event.target.value
            const match = /(?:^|\s)@([^\s@]*)$/.exec(text)
            setPicker(
              match && prompt.contextIds.length < 6 && event.target.selectionEnd === text.length
                ? { query: match[1], at: text.length - match[1].length - 1 }
                : null,
            )
            setCursor(0)
            patch({
              text,
              selection: text ? (prompt.selection === null ? null : (target ?? undefined)) : undefined,
            })
          }}
        />
        <button
          className="icon"
          title="Attach vault file"
          aria-label="Attach vault file"
          disabled={locked || prompt.contextIds.length >= 6}
          aria-expanded={!!picker}
          onClick={() => {
            setCursor(0)
            setPicker(picker ? null : { query: '' })
          }}
        >
          <Paperclip size={16} />
        </button>
        {!expanded && (
          <button
            className="icon ai-history"
            title="Page chat history"
            aria-label="Page chat history"
            aria-expanded={false}
            onClick={() => {
              follow.current = true
              expand(true)
              void book.refresh(id)
            }}
          >
            <History size={17} />
          </button>
        )}
        {pending ? (
          <button
            className="icon primary"
            title="Stop"
            aria-label="Stop"
            onClick={() => pending.controller.abort()}
          >
            <Square fill="currentColor" size={12} />
          </button>
        ) : (
          <button
            className="icon primary"
            title={disabled || 'Send to AI'}
            aria-label="Send to AI"
            disabled={!!page.pending || locked || !!disabled || missing || !prompt.text.trim()}
            onClick={send}
          >
            <ArrowUp size={17} />
          </button>
        )}
      </div>
    </div>
  )
}
