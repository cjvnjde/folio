import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { MessageCircle } from 'lucide-react'
import { matches, type SourceRange } from '../markdown/passages'
import { animateHeight } from './animateHeight'
import { ChatHeader } from './ChatHeader'
import { NotEdited } from './Edits'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { Activity, Messages } from './Messages'
import { chatPending, conversation } from './pageState'
import { Prompt } from './Prompt'
import type { Surface } from './types'
import { useFollowLog } from './useFollowLog'
import { useReferencePreview } from './useReferencePreview'

interface Props extends Surface {
  input: RefObject<HTMLElement | null>
  /** Set to what quotes a passage in the prompt. */
  insertPassage: RefObject<((range: SourceRange) => void) | null>
  /** Whether the floating chat shows its conversation. */
  expanded: boolean
  expand: (value: boolean) => void
  close: () => void
}

/** The page's chat with its prompt, floating over the note or docked beside it. */
export function Composer(props: Props) {
  const { book, page, doc, options, expanded, expand, close, input } = props
  const { id } = doc
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState(false)
  const [writing, resize] = useState(false)
  const [large, setLarge] = useState(false)
  const reference = useReferencePreview(root, options.vault)
  const docked = !!options.chatHost
  const focused = focus || menu
  const pending = chatPending(page)
  // A question to the owner shows without a click, or nobody would know that the assistant waits.
  const open = docked || ((focused || !!pending?.question) && expanded)
  const chat = conversation(page)
  const missed = page.conversationId ? page.missed[page.conversationId] : undefined
  const hasDraft = !!page.drafts.prompt.text && !pending
  const { unread } = page
  useLayoutEffect(() => {
    if (open && unread) book.set(id, { unread: false })
  }, [book, id, open, unread])
  useLayoutEffect(() => {
    if (docked) return
    const element = root.current!
    const area = element.closest<HTMLElement>('.document-area')!
    const update = () => {
      area.style.setProperty('--bottom-space', `${element.offsetHeight + 34}px`)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      observer.disconnect()
      area.style.removeProperty('--bottom-space')
    }
  }, [docked])
  const shown = open ? (docked ? 'side:' : 'inline:') + (page.conversationId ?? id) : null
  useFollowLog(log, shown, pending, chat, options.tasks.list)

  function internal(target: EventTarget | null) {
    return (
      target instanceof Element &&
      (root.current?.contains(target) ||
        target.closest(
          '.ai-passage-preview, .ai-menu-anchor, .chat-panel > .resize, .icon-picker[aria-label="Chat icon"]',
        ))
    )
  }
  // Whoever comes to the chat while an answer waits wants to read it.
  function enter() {
    setFocus(true)
    if (unread) expand(true)
  }
  function minimize() {
    reference.hide()
    setFocus(false)
    setMenu(false)
    if (!hasDraft) resize(false)
    setLarge(false)
  }
  // A click into an embedded page takes the focus, also from the window, without
  // saying where to. That shows only once the browser has moved the focus.
  const leaving = useRef<number>(undefined)
  function leave() {
    window.clearTimeout(leaving.current)
    leaving.current = window.setTimeout(() => {
      if (!document.hasFocus() || !root.current?.contains(document.activeElement)) minimize()
    })
  }
  useEffect(() => () => window.clearTimeout(leaving.current), [])
  const pointed = useEffectEvent((event: PointerEvent) => {
    if (!internal(event.target)) minimize()
  })
  const blurred = useEffectEvent(leave)
  useLayoutEffect(() => {
    if (!focused) return
    document.addEventListener('pointerdown', pointed, true)
    window.addEventListener('blur', blurred)
    return () => {
      document.removeEventListener('pointerdown', pointed, true)
      window.removeEventListener('blur', blurred)
    }
  }, [focused])
  function toggleSize() {
    const el = log.current
    const atEnd = el && el.scrollHeight - el.scrollTop - el.clientHeight < 4
    animateHeight(el, () => setLarge(!large))
    if (atEnd) el.scrollTop = el.scrollHeight
  }
  const classes = [
    'ai-composer',
    (hasDraft || unread) && 'has-title',
    docked && 'is-docked',
    open && 'is-expanded',
    (focused || (open && !docked)) && 'is-focused',
    writing && 'is-writing',
    large && open && !docked && 'is-large',
  ]
  return (
    <div
      ref={root}
      tabIndex={-1}
      className={classes.filter(Boolean).join(' ')}
      role="region"
      aria-label="Chat"
      {...reference.events}
      onClick={(event) => {
        const file = (event.target as Element).closest<HTMLElement>('button.ai-mention')
        if (file) {
          file.focus({ preventScroll: true })
          reference.show(file)
          return
        }
        const id = Number((event.target as Element).closest<HTMLElement>('.ai-passage')?.dataset.passage)
        const passage = page.drafts.prompt.passages?.find((p) => p.id === id)
        const current = options.editor.current
        if (passage && current) {
          if (matches(current.getText(), passage)) current.jump(passage.from, passage.to)
          else options.onError('This passage has changed. Select it again.')
        }
      }}
      onFocus={enter}
      // Not on pointerdown: Safari drops a tap that changes the page before it
      // ends, and only a second one would bring up the keyboard.
      onClickCapture={enter}
      onBlur={(event) => {
        if (menu || internal(event.relatedTarget)) return
        if (event.relatedTarget) minimize()
        else leave()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented && !event.nativeEvent.isComposing && !menu) {
          event.preventDefault()
          if (document.activeElement?.matches('button.ai-mention'))
            input.current?.focus({ preventScroll: true })
          else close()
        }
      }}
    >
      {reference.card}
      <ChatHeader
        {...{ book, page, doc, options, input, docked, expand, close }}
        read={unread && !open ? () => focusWithoutKeyboard(input.current) : undefined}
        size={open && !docked ? { large, toggle: toggleSize } : undefined}
        onMenu={setMenu}
      />
      {open && (
        <div className="ai-log" ref={log}>
          {docked && !chat && !pending && !page.loading && !page.errors.page && (
            <div className="ai-chat-empty">
              <MessageCircle size={24} />
              <strong>Chat about this note</strong>
              <p>
                {options.session.ai.configured
                  ? 'Ask a question or select a passage in the note.'
                  : 'Connect an AI provider to send messages.'}
              </p>
            </div>
          )}
          {chat && (
            <Messages
              chat
              items={chat.messages}
              edits={page.edits}
              doc={doc}
              options={options}
              onMenu={setMenu}
            />
          )}
          {pending && (
            <>
              <Messages chat items={[pending.user]} doc={doc} options={options} />
              <Activity pending={pending} />
            </>
          )}
          {missed && !pending && (
            <NotEdited
              reuse={() => {
                book.prompt(id, missed)
                input.current?.focus({ preventScroll: true })
              }}
            />
          )}
          {page.errors.page && (
            <div className="ai-warning" role="alert">
              {page.errors.page}
            </div>
          )}
        </div>
      )}
      <Prompt {...props} root={root} focused={focused} writing={writing} resize={resize} onMenu={setMenu} />
    </div>
  )
}
