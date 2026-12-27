import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { MessageCircle } from 'lucide-react'
import type { ChatMessage } from '../api'
import type { Quoted } from '../markdown/passages'
import { animateHeight } from './animateHeight'
import { ChatHeader } from './ChatHeader'
import { NotEdited } from './Edits'
import { Failure } from './Failure'
import { showPassage } from './context'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { Activity, Messages } from './Messages'
import type { ChatActions } from './MessageTools'
import { unavailable } from './models'
import { isNew } from './ownChat'
import { chatEnd, chatPending, conversation, failure, isUnknown, isUnread, occupied } from './pageState'
import { Prompt } from './Prompt'
import { OwnChatHeader } from './OwnChatHeader'
import type { Surface } from './types'
import { useFollowLog } from './useFollowLog'
import { useReferencePreview } from './useReferencePreview'
import { useVersionPlace } from './useVersionPlace'
import { shownChat } from './versions'

interface Props extends Surface {
  input: RefObject<HTMLElement | null>
  /** Set to what quotes a passage in the prompt. */
  insertPassage: RefObject<((range: Quoted) => void) | null>
  /** Whether the floating chat shows its conversation. */
  expanded: boolean
  expand: (value: boolean) => void
  /** Moves the chat beside the note, or over it. */
  move?: (beside: boolean) => void
  close: () => void
}

/**
 * The page's chat with its prompt, floating over the note or docked beside it. A chat
 * without a note is docked too, and can have the whole page.
 */
export function Composer(props: Props) {
  const { book, page, doc, options, expanded, expand, move, close, input } = props
  const { id } = doc
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState(false)
  const [writing, resize] = useState(false)
  const [large, setLarge] = useState(false)
  const reference = useReferencePreview(root, options.vault)
  const docked = !!options.chatHost
  const { own } = options
  const focused = focus || menu
  const pending = chatPending(page)
  // A question to the owner shows without a click, or nobody would know that the assistant waits.
  const open = docked || ((focused || !!pending?.question) && expanded)
  const chat = conversation(page)
  const { question, after } = chatEnd(page)
  const version = useMemo(() => chat && shownChat(chat, { question, after }), [chat, question, after])
  const failed = page.conversationId ? failure(page) : undefined
  const missed = page.conversationId ? page.missed[page.conversationId] : undefined
  const hasDraft = !!page.drafts.prompt.text
  const error = page.errors[page.conversationId ?? '']
  const unread = isUnread(page)
  // An answer to read, or a question of the assistant.
  const news = unread || !!pending?.question
  useLayoutEffect(() => {
    if (open && unread) book.unread(id, page.conversationId!, false)
  }, [book, id, open, unread, page.conversationId])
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
  useFollowLog(log, shown, pending, version, options.tasks.list)
  const keepPlace = useVersionPlace(log, version)

  // A dialog is above the whole page, and what was open is there again after it.
  function internal(target: EventTarget | null) {
    return (
      target instanceof Element &&
      (root.current?.contains(target) ||
        target.closest('.ai-passage-preview, .source-card, .ai-menu-anchor, dialog, .chat-panel > .resize'))
    )
  }
  // Whoever comes to the chat while something new waits in it wants to read it.
  function enter() {
    setFocus(true)
    if (news && !open) expand(true)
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
      if (!document.hasFocus() || !internal(document.activeElement)) minimize()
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
  // Sends a message once more, in place of the unsent one.
  function resend(message: ChatMessage, text = message.text) {
    const { messages } = version!
    const after = messages[messages.indexOf(message) - 1]?.id ?? ''
    void book.again(id, message, text, after)
    // The button that was pressed goes away.
    focusWithoutKeyboard(input.current)
  }
  const free = !page.pending && !unavailable(options)
  const actions: ChatActions = {
    versions: version?.versions ?? new Map(),
    show: (question, arrow) => {
      keepPlace(arrow)
      book.showVersion(id, page.conversationId!, question)
    },
    again: free ? (answer) => resend(version!.messages[version!.messages.indexOf(answer) - 1]) : undefined,
    change: free ? resend : undefined,
    editing: page.editing,
    edit: (editing) => {
      book.set(id, { editing })
      if (!editing) focusWithoutKeyboard(input.current)
    },
    onMenu: setMenu,
  }
  const folds = {
    open: page.unfolded,
    toggle: (answer: string, open: boolean) => book.unfold(id, answer, open),
  }
  function toggleSize() {
    const el = log.current
    const atEnd = el && el.scrollHeight - el.scrollTop - el.clientHeight < 4
    animateHeight(el, () => setLarge(!large))
    if (atEnd) el.scrollTop = el.scrollHeight
  }
  const classes = [
    'ai-composer',
    (hasDraft || news) && 'has-title',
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
        if (passage) showPassage(options.editor.current, passage, options.onError)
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
      {own ? (
        <OwnChatHeader {...{ book, page, doc, options, own, input }} onMenu={setMenu} />
      ) : (
        <ChatHeader
          {...{ book, page, doc, options, input, docked, expand, move, close }}
          read={news && !open ? () => focusWithoutKeyboard(input.current) : undefined}
          size={open && !docked ? { large, toggle: toggleSize } : undefined}
          onMenu={setMenu}
        />
      )}
      {open && (
        <div className="ai-log" ref={log}>
          {docked && !chat && !pending && !failed && !error && (own?.fresh || !isUnknown(page)) && (
            <div className="ai-chat-empty">
              {own && !isNew(page, own) ? (
                <p role="status">{page.historyError || 'Chats need a connection'}</p>
              ) : (
                <>
                  <MessageCircle size={24} />
                  <strong>{own ? 'New chat' : 'Chat about this note'}</strong>
                  <p>
                    {!options.session.ai.configured
                      ? 'Connect an AI provider to send messages.'
                      : own
                        ? 'The assistant can research, and read and write your notes.'
                        : 'Ask a question or select a passage in the note.'}
                  </p>
                </>
              )}
            </div>
          )}
          <Messages
            chat
            items={[...(version?.messages ?? []), ...(pending ? [pending.user] : [])]}
            sent={pending?.user}
            latest={!pending}
            {...{ doc, options, folds, actions }}
          />
          {pending && (
            <Activity
              chat
              {...{ pending, folds, doc, options }}
              answered={() => focusWithoutKeyboard(input.current)}
            />
          )}
          {missed && !pending && (
            <NotEdited
              reuse={() => {
                book.reuse(id, missed)
                input.current?.focus({ preventScroll: true })
              }}
            />
          )}
          {!pending && (
            <Failure
              {...{ failed, error }}
              waits={occupied(page)}
              goOn={(run) => void book.goOn(doc.id, run)}
            />
          )}
        </div>
      )}
      <Prompt {...props} root={root} focused={focused} writing={writing} resize={resize} onMenu={setMenu} />
    </div>
  )
}
