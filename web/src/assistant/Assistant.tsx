import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import { MessageCircle, MessageSquarePlus } from 'lucide-react'
import type { Thread } from '../api'
import type { SourceRange } from '../markdown/passages'
import type { AssistantHandle, AssistantProps } from './types'
import { Book } from './book'
import { errorMessage } from '../lib/errors'
import { anchor, matches } from '../markdown/passages'
import { Composer } from './Composer'
import { TypingTools } from '../editor/TypingTools'
import { keys } from '../ui/shortcuts'
import { useTouch, useTouchTyping } from '../ui/typing'
import { FormatButtons } from '../editor/FormatButtons'
import { TextMenu } from '../editor/TextMenu'
import { Threads } from './Threads'
import './assistant.css'

function useSettledSelection(id: string, text: string | undefined, selection: SourceRange | null) {
  const [dragging, drag] = useState(false)
  const [settled, settle] = useState(false)
  const [dismissed, dismiss] = useState<SourceRange | null>(null)
  useEffect(() => {
    const start = (event: PointerEvent) => {
      if (
        event.isPrimary &&
        event.target instanceof Element &&
        event.target.closest('.folio-editor .cm-content')
      ) {
        dismiss(null)
        drag(true)
      }
    }
    const end = () => drag(false)
    document.addEventListener('pointerdown', start, true)
    document.addEventListener('pointerup', end, true)
    document.addEventListener('pointercancel', end, true)
    window.addEventListener('blur', end)
    return () => {
      document.removeEventListener('pointerdown', start, true)
      document.removeEventListener('pointerup', end, true)
      document.removeEventListener('pointercancel', end, true)
      window.removeEventListener('blur', end)
    }
  }, [])
  const last = useRef({ id, text })
  // CodeMirror also reports fresh coordinates on scroll; only debounce range changes.
  useLayoutEffect(() => {
    const before = last.current
    last.current = { id, text }
    const empty = !selection || selection.from === selection.to
    // A new style moves the selected text, not the selection.
    if (settled && !dragging && !empty && before.id === id && before.text !== text) return
    settle(false)
    if (dragging || empty) return
    const timer = window.setTimeout(() => settle(true), 180)
    return () => window.clearTimeout(timer)
  }, [id, dragging, selection?.from, selection?.to, selection?.quote])
  useLayoutEffect(() => {
    if (!selection) dismiss(null)
  }, [selection])
  return { settled, dismissed, dismiss }
}

const Assistant = forwardRef<AssistantHandle, AssistantProps>(function Assistant(options, ref) {
  const { vault, selection, rect, commentsHost, chatHost, editor } = options
  const doc = vault.doc?.kind === 'note' && !vault.doc.deleted ? vault.doc : null
  const id = doc?.id ?? ''
  const [book] = useState(() => new Book(options))
  const page = useSyncExternalStore(book.subscribe, () => book.get(id))
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLElement>(null)
  const insertPassage = useRef<((range: SourceRange) => void) | null>(null)
  const pendingRange = useRef<SourceRange | null>(null)
  const focusOnRestore = useRef(false)
  const [expanded, expand] = useState(false)
  const [active, activate] = useState<string | null>(null)
  const [moving, reattach] = useState<Thread | null>(null)
  const [bounds, setBounds] = useState<DOMRect | null>(null)
  const enabled = options.preferences.enabled
  const { typing, covered, pushed, leave } = useTouchTyping()
  const touch = useTouch()
  // Open local drafts immediately. Refresh history when a new or restored
  // note is also available to the server, including after reconnecting.
  const available = !!doc?.revision && !vault.restoring && vault.online && !vault.expired
  const { settled, dismissed, dismiss } = useSettledSelection(id, doc?.text, selection)
  const room = !!bounds && bounds.width >= 780 && !commentsHost && !chatHost
  const floating = room && (active || doc?.threads?.some((t) => t.status === 'open'))
  const wasFloating = useRef(false)

  useLayoutEffect(() => {
    book.props = options
  })
  useLayoutEffect(() => book.connect(), [book])
  useLayoutEffect(() => {
    if (!options.minimized && focusOnRestore.current) {
      focusOnRestore.current = false
      if (pendingRange.current) insertPassage.current?.(pendingRange.current)
      pendingRange.current = null
      input.current?.focus({ preventScroll: true })
    }
  }, [options.minimized])
  useLayoutEffect(() => {
    if (!enabled) book.stop()
    expand(false)
  }, [book, id, enabled])
  useLayoutEffect(() => {
    void book.open(id)
  }, [book, id, enabled, available])
  useLayoutEffect(() => {
    if (doc) book.follow(doc)
  }, [book, doc])
  useLayoutEffect(() => {
    activate(null)
    reattach(null)
    dismiss(null)
  }, [id])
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
    const style = root.current?.closest<HTMLElement>('.workspace')?.style
    style?.setProperty('--keyboard', `${covered}px`)
    style?.setProperty('--pushed', `${pushed}px`)
  }, [id, covered, pushed])
  useLayoutEffect(() => {
    if (wasFloating.current && !room && active && !commentsHost && !chatHost) options.showComments()
    wasFloating.current = !!floating
  }, [room, floating, active, commentsHost, chatHost])
  useEffect(() => {
    if (!active) return
    const blur = (event: Event) => {
      if (event.target instanceof Element && !event.target.closest('.ai-card.is-active, .ai-menu-anchor'))
        deactivate()
    }
    document.addEventListener('pointerdown', blur, true)
    document.addEventListener('focusin', blur, true)
    return () => {
      document.removeEventListener('pointerdown', blur, true)
      document.removeEventListener('focusin', blur, true)
    }
  }, [active, book, id])

  function deactivate() {
    const { drafts, pending } = book.get(id)
    if (
      active &&
      pending?.threadId !== active &&
      !drafts.inputs[active]?.text.trim() &&
      drafts.comments.some((t) => t.id === active)
    )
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
    if (!thread) return deactivate()
    dismiss(thread)
    if (thread.status !== 'detached' && doc && matches(doc.text, thread)) {
      const point = editor.current?.coordsAt(thread.from)
      if (!point || !bounds || point.bottom < bounds.top || point.top > bounds.bottom)
        editor.current?.jump(thread.from, thread.to)
    }
    reveal(thread.id, thread.status !== 'open')
  }
  function comment(range: SourceRange) {
    if (!doc || !matches(doc.text, range)) return
    dismiss(range)
    reveal(book.newThread(doc, range))
  }
  // On a touch screen the note would bring up a keyboard nobody asked for.
  function refocus() {
    if (!touch) editor.current?.focus()
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }
  function focusChat() {
    if (options.minimized) {
      focusOnRestore.current = true
      options.setMinimized(false)
    } else input.current?.focus({ preventScroll: true })
  }
  function compose(range: SourceRange | null) {
    if (!doc || !enabled) return
    dismiss(range)
    deactivate()
    if (commentsHost && window.matchMedia('(max-width: 760px)').matches) options.hideComments()
    if (range && (!page.pending || page.pending.threadId)) {
      if (options.minimized) pendingRange.current = range
      else insertPassage.current?.(range)
    }
    focusChat()
  }
  useImperativeHandle(ref, () => ({
    compose,
    comment,
    commentMedia(range, create) {
      // Comments are AI threads; they're off with AI.
      if (!enabled) return
      if (create) return comment(range)
      if (!doc || !matches(doc.text, range)) return
      const existing = doc.threads.find(
        (t) => t.status === 'open' && t.from === range.from && t.to === range.to && t.quote === range.quote,
      )
      dismiss(selection)
      reveal(existing?.id ?? book.newThread(doc, range))
    },
    showThread(key) {
      const thread = doc?.threads?.find((t) => t.id === key)
      if (thread) select(thread)
    },
    collapse,
  }))

  if (!doc) return null
  async function attach(range: SourceRange) {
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
      else if (page.drafts.comments.some((t) => t.id === moving.id)) book.newThread(doc, range, moving.id)
      if (book.props.vault.doc?.id === id) {
        dismiss(range)
        reveal(moving.id)
      }
    } catch (error) {
      options.onError(errorMessage(error))
    }
  }
  const surface = { doc, options, page, book }
  const composer =
    enabled &&
    (options.minimized ? (
      <button
        className="ai-bubble"
        aria-label="Restore page chat"
        title="Restore page chat"
        onClick={focusChat}
      >
        <MessageCircle size={18} />
        {page.pending && !page.pending.threadId && <span role="status" aria-label="Working" />}
      </button>
    ) : (
      <Composer
        {...surface}
        key={id}
        input={input}
        insertPassage={insertPassage}
        expanded={expanded}
        expand={expand}
        close={() => {
          collapse()
          refocus()
        }}
      />
    ))
  const threads = (
    <Threads
      {...surface}
      key={`threads-${id}`}
      comment={comment}
      active={active}
      select={select}
      floating={!!floating}
      reattach={(thread) => {
        reattach(thread)
        dismiss(selection)
        activate(null)
        if (commentsHost) options.hideComments()
        refocus()
      }}
      close={() => {
        deactivate()
        if (commentsHost) options.hideComments()
        refocus()
      }}
    />
  )
  const passage =
    selection &&
    rect &&
    bounds &&
    // Selected table cells offer only AI actions.
    (enabled || moving || rect.table !== 'cells') &&
    (dismissed?.from !== selection.from ||
      dismissed.to !== selection.to ||
      dismissed.quote !== selection.quote) &&
    selection
  // On touch, the handles and the phone's own menu are around the text. The
  // actions stay out of their way, in the bar at the bottom.
  const docked = touch && passage
  const show = !touch && settled && passage
  const passageY = rect && bounds ? rect.top - bounds.top : 18
  const formats = (passage && editor.current?.formats()) || []
  return (
    <div
      className={`ai-layer${typing ? ' is-typing' : ''}${docked ? ' is-selecting' : ''}`}
      ref={root}
      onFocusCapture={(event) => {
        if (event.target.closest('.ai-composer')) dismiss(selection)
      }}
    >
      {chatHost ? createPortal(composer, chatHost) : composer}
      <TypingTools
        editor={editor}
        typing={typing}
        working={!!page.pending && !page.pending.threadId}
        chat={
          enabled
            ? () => {
                const range = editor.current?.getSelection() ?? null
                // The chat bar has to be back before it can take the focus.
                leave()
                flushSync(() => dismiss(range))
                compose(range)
              }
            : undefined
        }
        passage={
          docked
            ? {
                formats,
                table: rect?.table,
                comment: enabled ? () => comment(docked) : undefined,
                reattach: moving ? () => void attach(docked) : undefined,
                cancel: () => reattach(null),
              }
            : undefined
        }
      />
      {commentsHost ? createPortal(threads, commentsHost) : floating && threads}
      {moving && !passage && (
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
            left: `clamp(min(50%, 232px), ${rect.left + rect.width / 2 - bounds.left}px, max(50%, 100% - 232px))`,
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
              {!rect.table && (
                <>
                  <TextMenu editor={editor} />
                  <span className="ai-divider" />
                </>
              )}
              {rect.table !== 'cells' && (
                <FormatButtons current={formats} format={(kind) => editor.current?.format(kind)} />
              )}
              {rect.table !== 'cells' && enabled && <span className="ai-divider" />}
              {enabled && (
                <button
                  title={`Add to chat (${keys('Mod-j')})`}
                  aria-label="Add to chat"
                  disabled={!!page.pending && !page.pending.threadId}
                  onClick={() => compose(selection)}
                >
                  <MessageCircle size={16} /> <span>Chat</span>
                </button>
              )}
              {enabled && (
                <button
                  title={`Comment (${keys('Mod-Alt-m')})`}
                  aria-label="Comment"
                  onClick={() => comment(selection)}
                >
                  <MessageSquarePlus size={16} /> <span>Comment</span>
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
})

export default Assistant
