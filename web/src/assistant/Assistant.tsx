import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import {
  Bold,
  ChevronDown,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  MessageSquarePlus,
  Quote,
  Strikethrough,
  Type,
  Underline,
  type LucideIcon,
} from 'lucide-react'
import type { AssistantHandle, AssistantProps, Format, Range, Thread } from '../types'
import { Book, errorMessage } from './book'
import { anchor, matches } from './changes'
import { Composer } from './Composer'
import { Popup } from './feedback'
import { Threads } from './Threads'
import './assistant.css'

const inline: [Format, string, LucideIcon][] = [
  ['bold', 'Bold', Bold],
  ['italic', 'Italic', Italic],
  ['underline', 'Underline', Underline],
  ['strike', 'Strikethrough', Strikethrough],
  ['code', 'Inline code', Code],
  ['link', 'Link', Link],
]
const blocks: [Format, string, LucideIcon][] = [
  ['text', 'Text', Type],
  ['h1', 'Heading 1', Heading1],
  ['h2', 'Heading 2', Heading2],
  ['h3', 'Heading 3', Heading3],
  ['bullet', 'Bulleted list', List],
  ['number', 'Numbered list', ListOrdered],
  ['task', 'Task list', ListChecks],
  ['quote', 'Quote', Quote],
]

const Assistant = forwardRef<AssistantHandle, AssistantProps>(function Assistant(options, ref) {
  const { vault, selection, rect, commentsHost, chatHost, editor } = options
  const doc = vault.doc?.kind === 'note' && !vault.doc.deleted ? vault.doc : null
  const id = doc?.id ?? ''
  const [book] = useState(() => new Book(options))
  const page = useSyncExternalStore(book.subscribe, () => book.get(id))
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [expanded, expand] = useState(false)
  const [active, activate] = useState<string | null>(null)
  const [moving, reattach] = useState<Thread | null>(null)
  const [dismissed, dismiss] = useState<Range | null>(null)
  const [bounds, setBounds] = useState<DOMRect | null>(null)
  const unsaved = page.drafts.unsaved
  const room = !!bounds && bounds.width >= 920 && !commentsHost && !chatHost
  const floating = room && (!!unsaved || doc?.threads?.some((t) => t.status === 'open' || t.id === active))
  const wasFloating = useRef(false)

  useLayoutEffect(() => {
    book.props = options
  })
  useLayoutEffect(() => book.connect(), [book])
  useLayoutEffect(() => {
    void book.open(id)
    expand(false)
    activate(null)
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
    if (wasFloating.current && !room && active && !commentsHost && !chatHost) options.showComments()
    wasFloating.current = !!floating
  }, [room, floating, active, commentsHost, chatHost])
  useLayoutEffect(() => {
    if (!selection) dismiss(null)
  }, [selection])
  useEffect(() => {
    if (!active) return
    const blur = (event: Event) => {
      if (!(event.target instanceof Element) || event.target.closest('.ai-card, .ai-menu-anchor')) return
      const drafts = book.get(id).drafts
      if (drafts.unsaved?.id === active && !drafts.inputs[active]?.text && !book.get(id).pending)
        book.discard(id, active)
      activate(null)
    }
    document.addEventListener('pointerdown', blur, true)
    return () => document.removeEventListener('pointerdown', blur, true)
  }, [active, book, id])

  function deactivate() {
    if (active && unsaved?.id === active && !page.drafts.inputs[active]?.text && !page.pending)
      book.discard(id, active)
    activate(null)
  }
  function collapse() {
    expand(false)
    if (chatHost) options.hideChat()
    deactivate()
    reattach(null)
    dismiss(selection)
  }
  function reveal(key: string, side = false) {
    activate(key)
    reattach(null)
    expand(false)
    if ((!room || side) && !commentsHost) options.showComments()
  }
  function select(thread: Thread | null) {
    if (!thread) return activate(null)
    dismiss(thread)
    if (thread.status !== 'detached' && doc && matches(doc.text, thread))
      editor.current?.jump(thread.from, thread.to)
    reveal(thread.id, thread.status !== 'open')
  }
  function comment(range: Range) {
    if (!doc || !matches(doc.text, range)) return
    if (unsaved && page.drafts.inputs[unsaved.id]?.text && (unsaved.from !== range.from || unsaved.quote !== range.quote)) {
      options.onError('Finish or discard the current comment first.')
      select(unsaved)
      return
    }
    dismiss(range)
    reveal(book.newThread(doc, range))
  }
  useImperativeHandle(ref, () => ({
    compose(range) {
      if (!doc) return
      dismiss(range)
      deactivate()
      if (commentsHost && window.matchMedia('(max-width: 760px)').matches) options.hideComments()
      if (!page.pending || page.pending.threadId) book.prompt(id, { selection: range ?? undefined })
      input.current?.focus({ preventScroll: true })
    },
    comment,
    showThread(key) {
      const thread = doc?.threads?.find((t) => t.id === key)
      if (thread) select(thread)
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
      else if (moving.id === unsaved?.id) book.newThread(doc, range)
      if (book.props.vault.doc?.id === id) {
        dismiss(range)
        reveal(moving.id)
      }
    } catch (error) {
      options.onError(errorMessage(error))
    }
  }
  const surface = { doc, options, page, book }
  const composer = (
    <Composer
      {...surface}
      key={id}
      input={input}
      expanded={expanded}
      expand={expand}
      close={() => {
        collapse()
        editor.current?.focus()
      }}
    />
  )
  const threads = (
    <Threads
      {...surface}
      active={active}
      select={select}
      floating={!!floating}
      reattach={(thread) => {
        reattach(thread)
        dismiss(selection)
        activate(null)
        if (commentsHost) options.hideComments()
        editor.current?.focus()
      }}
      close={() => {
        deactivate()
        if (commentsHost) options.hideComments()
        editor.current?.focus()
      }}
    />
  )
  const show =
    selection && rect && bounds &&
    (dismissed?.from !== selection.from || dismissed.to !== selection.to || dismissed.quote !== selection.quote)
  const passageY = rect && bounds ? rect.top - bounds.top : 18
  return (
    <div
      className="ai-layer"
      ref={root}
      onFocusCapture={(event) => {
        if (event.target.closest('.ai-composer')) dismiss(selection)
      }}
    >
      {chatHost ? createPortal(composer, chatHost) : composer}
      {commentsHost ? createPortal(threads, commentsHost) : floating && threads}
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
            left: `clamp(min(50%, 196px), ${rect.left + rect.width / 2 - bounds.left}px, max(50%, 100% - 196px))`,
            top: `clamp(4px, ${passageY >= 48 ? passageY - 46 : rect.bottom - bounds.top + 8}px, 100% - var(--bottom-space) - 14px)`,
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
              {inline.map(([kind, label, Icon]) => (
                <button key={kind} title={label} aria-label={label} onClick={() => editor.current?.format(kind)}>
                  <Icon size={16} />
                </button>
              ))}
              <Popup label="Text type" trigger={<>Text <ChevronDown size={13} /></>} finalFocus={false}>
                {blocks.map(([kind, label, Icon]) => (
                  <Menu.Item key={kind} onClick={() => editor.current?.format(kind)}>
                    <Icon size={16} /> {label}
                  </Menu.Item>
                ))}
              </Popup>
              <span className="ai-divider" />
              <button title="Comment" aria-label="Comment" onClick={() => comment(selection)}>
                <MessageSquarePlus size={16} /> <span>Comment</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
})

export default Assistant
