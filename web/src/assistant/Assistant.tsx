import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { MessageSquare, PencilLine, Sparkles } from 'lucide-react'
import type { AssistantHandle, AssistantProps, Range, Thread } from '../types'
import { Book, errorMessage, type Mode } from './book'
import { anchor, matches } from './changes'
import { Composer } from './Composer'
import { Threads, type Filter } from './Threads'
import './assistant.css'

const Assistant = forwardRef<AssistantHandle, AssistantProps>(function Assistant(options, ref) {
  const { vault, selection, rect, commentsHost, editor } = options
  const doc = vault.doc?.kind === 'note' && !vault.doc.deleted ? vault.doc : null
  const id = doc?.id ?? ''
  const [book] = useState(() => new Book(options))
  const page = useSyncExternalStore(book.subscribe, () => book.get(id))
  const root = useRef<HTMLDivElement>(null)
  const [expanded, expand] = useState(false)
  const [active, activate] = useState<string | null>(null)
  const [filter, filterBy] = useState<Filter>('open')
  const [margin, setMargin] = useState(false)
  const [moving, reattach] = useState<Thread | null>(null)
  const [dismissed, dismiss] = useState<Range | null>(null)
  const [bounds, setBounds] = useState<DOMRect | null>(null)
  const unsaved = page.drafts.unsaved
  const selected = active === unsaved?.id ? unsaved : doc?.threads?.find((t) => t.id === active)
  const canFloat = () =>
    !!bounds && bounds.width >= 1420 && !root.current?.closest('.document-area.wide') && !commentsHost

  useLayoutEffect(() => {
    book.props = options
  })
  useLayoutEffect(() => book.connect(), [book])
  useLayoutEffect(() => {
    void book.open(id)
    expand(false)
    activate(null)
    filterBy('open')
    setMargin(false)
    reattach(null)
    dismiss(null)
  }, [book, id])
  useLayoutEffect(() => {
    if (!root.current) return
    const element = root.current
    const measure = () => setBounds(element.getBoundingClientRect())
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    window.visualViewport?.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.visualViewport?.removeEventListener('resize', measure)
    }
  }, [id])
  useLayoutEffect(() => {
    if (margin && !canFloat()) {
      setMargin(false)
      if (active && !commentsHost) options.showComments()
    }
  })
  useLayoutEffect(() => {
    if (!selection) dismiss(null)
  }, [selection])
  useLayoutEffect(() => {
    if (selected) filterBy(selected.status)
  }, [selected?.id, selected?.status])

  function collapse() {
    expand(false)
    setMargin(false)
    activate(null)
    reattach(null)
    dismiss(selection)
  }
  function select(thread: Thread | null) {
    activate(thread?.id ?? null)
    if (!thread) {
      setMargin(false)
      return
    }
    filterBy(thread.status)
    dismiss(thread)
    if (thread.status !== 'detached' && doc && matches(doc.text, thread))
      editor.current?.jump(thread.from, thread.to)
  }
  function reveal(key: string) {
    activate(key)
    reattach(null)
    expand(false)
    if (canFloat()) setMargin(true)
    else options.showComments()
  }
  function comment(range: Range, mode: Mode) {
    if (!doc || !matches(doc.text, range)) return
    const input = unsaved && page.drafts.inputs[unsaved.id]
    if (input?.text && unsaved && (unsaved.from !== range.from || unsaved.quote !== range.quote)) {
      options.onError('Finish or discard the current draft before starting another thread.')
      reveal(unsaved.id)
      return
    }
    dismiss(range)
    filterBy('open')
    reveal(book.newThread(doc, range, mode))
  }
  useImperativeHandle(ref, () => ({
    compose(range) {
      if (!doc) return
      collapse()
      if (commentsHost && window.matchMedia('(max-width: 760px)').matches) options.hideComments()
      if (!page.pending || page.pending.threadId) book.prompt(id, { selection: range })
      root.current
        ?.querySelector<HTMLTextAreaElement>('.ai-composer textarea')
        ?.focus({ preventScroll: true })
    },
    comment,
    showThread(key) {
      const thread = doc?.threads?.find((t) => t.id === key)
      if (!thread) return
      select(thread)
      reveal(key)
    },
    collapse,
  }))

  if (!doc) return null
  async function attach(range: Range) {
    if (!moving || !doc || !matches(doc.text, range)) return
    const thread = doc.threads?.find((t) => t.id === moving.id)
    try {
      if (thread)
        await vault.thread({
          ...thread,
          ...anchor(doc, range),
          updatedAt: new Date().toISOString(),
          status: 'open',
        })
      else if (moving.id === unsaved?.id) book.newThread(doc, range, page.drafts.inputs[moving.id].mode)
      if (book.props.vault.doc?.id === id) {
        dismiss(range)
        filterBy('open')
        reveal(moving.id)
      }
    } catch (error) {
      options.onError(errorMessage(error))
    }
  }
  const surface = { doc, options, page, book }
  const threads = (
    <Threads
      {...surface}
      active={active}
      filter={filter}
      select={select}
      floating={margin && !commentsHost}
      filterBy={filterBy}
      reattach={(thread) => {
        reattach(thread)
        setMargin(false)
        activate(null)
        options.hideComments()
        editor.current?.focus()
      }}
      close={() => {
        collapse()
        if (commentsHost) options.hideComments()
        editor.current?.focus()
      }}
    />
  )
  const show =
    selection &&
    rect &&
    bounds &&
    (moving ||
      dismissed?.from !== selection.from ||
      dismissed.to !== selection.to ||
      dismissed.quote !== selection.quote)
  const passageY = rect && bounds ? rect.top - bounds.top : 18
  return (
    <div className="ai-layer" ref={root}>
      <Composer
        {...surface}
        key={id}
        expanded={expanded}
        expand={expand}
        close={() => {
          collapse()
          editor.current?.focus()
        }}
      />
      {commentsHost
        ? createPortal(threads, commentsHost)
        : margin &&
          selected && (
            <aside
              className="ai-margin"
              style={{ top: `clamp(12px, ${passageY}px, max(12px, 100% - 440px))` }}
            >
              {threads}
            </aside>
          )}
      {moving && !show && (
        <div className="ai-toolbar row">
          Select a passage to reattach. <button onClick={() => reattach(null)}>Cancel</button>
        </div>
      )}
      {show && (
        <div
          role="group"
          aria-label="Passage actions"
          className="ai-toolbar row"
          style={{
            left: `clamp(min(50%, 174px), ${rect.left + rect.width / 2 - bounds.left}px, max(50%, 100% - 174px))`,
            top: `clamp(4px, ${passageY >= 48 ? passageY - 46 : rect.bottom - bounds.top + 8}px, 100% - var(--bottom-space) - 20px)`,
          }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {moving ? (
            <>
              <button onClick={() => void attach(selection)}>Reattach here</button>
              <button onClick={() => reattach(null)}>Cancel</button>
            </>
          ) : (
            <>
              <button className="row" onClick={() => comment(selection, 'comment')}>
                <MessageSquare size={14} /> Comment
              </button>
              <button className="row" onClick={() => comment(selection, 'ask')}>
                <Sparkles size={14} /> Ask AI
              </button>
              <button className="row" onClick={() => comment(selection, 'edit')}>
                <PencilLine size={14} /> Edit selection
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
})

export default Assistant
