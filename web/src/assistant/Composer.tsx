import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type SyntheticEvent,
} from 'react'
import { MessageCircle } from 'lucide-react'
import type { ChatMessage, Passage } from '../api'
import { chatAt } from '../chats/links'
import { lightOnPage, markParts, partMarks, watchParts } from '../editor/parts/partMarks'
import { findAgain, partKey, type Quoted } from '../markdown/passages'
import { forInputMethod } from '../ui/inputMethod'
import { useTouch } from '../ui/typing'
import { useExit } from '../ui/useExit'
import { ChatHeader } from './ChatHeader'
import { NotEdited } from './Edits'
import { zoom } from '../editor/media/lightbox'
import { Failure } from './Failure'
import { isBlank } from './drafts'
import { focusWithoutKeyboard } from './focusWithoutKeyboard'
import { Activity, Messages } from './Messages'
import type { ChatActions } from './MessageTools'
import { unavailable } from './models'
import { isNew } from './ownChat'
import {
  answerId,
  chatEnd,
  chatPending,
  conversation,
  failure,
  isUnknown,
  isUnread,
  occupied,
} from './pageState'
import { joinParts, light, partAt, showPart } from './parts'
import { Prompt } from './Prompt'
import { OwnChatHeader } from './OwnChatHeader'
import { staysOpen } from './staysOpen'
import { waits } from './steps'
import type { Surface } from './types'
import { useChatHeight } from './useChatHeight'
import { useFollowLog } from './useFollowLog'
import { useReferencePreview } from './useReferencePreview'
import { useVersionPlace } from './useVersionPlace'
import { shownChat } from './versions'
import { WorkList } from './Work'

interface Props extends Surface {
  input: RefObject<HTMLElement | null>
  /** Set to what adds a part to the prompt. */
  insertPart: RefObject<((part: Quoted) => void) | null>
  /** Whether the floating chat shows its conversation. */
  expanded: boolean
  expand: (value: boolean) => void
  /** Whether the conversation is there at once, and doesn't grow out of the field. */
  still?: boolean
  onFold?: () => void
  /** Moves the chat beside the note, or over it. */
  move?: (beside: boolean) => void
  close: () => void
}

/**
 * The page's chat with its prompt, floating over the note or docked beside it. A chat
 * without a note is docked too, and can have the whole page.
 */
export function Composer(props: Props) {
  const { book, page, doc, options, expanded, expand, still, onFold, move, close, input } = props
  const { id } = doc
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState(false)
  const [writing, resize] = useState(false)
  const height = useChatHeight(log, options)
  const reference = useReferencePreview(root, options.vault, doc.text)
  const docked = !!options.chatHost
  const touch = useTouch()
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
  const { passages: unsent } = page.drafts.prompt
  const hasDraft = !isBlank(page.drafts.prompt)
  const error = page.errors[page.conversationId ?? '']
  const unread = isUnread(page)
  // An answer to read, or a question of the assistant.
  const news = unread || !!pending?.question
  // While the conversation is folded, a line above the field says what the assistant does.
  const working = !open && pending && !waits(pending) ? pending : undefined
  const [listed, list] = useState('')
  const isListed = !!working && listed === answerId(working)
  const work = useExit(isListed ? working : null)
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
  const items: ChatMessage[] = [...(version?.messages ?? []), ...(pending ? [pending.user] : [])]
  const begun = items.length > 0 || !!failed
  const over = open && !docked

  // The page shows what the unsent message points at. Once someone has seen the chat, it also shows
  // that of the last message, and a part that was pressed.
  const [seen, setSeen] = useState(open)
  if (open && !seen) setSeen(true)
  const [pressed, press] = useState<Passage>()
  const last = seen ? items.findLast(({ author }) => author === 'user')?.passages : undefined
  const sent = useMemo(() => joinParts(last, pressed && [pressed]), [last, pressed])
  useLayoutEffect(() => {
    const keys = new Set(unsent?.map(partKey))
    markParts(id, [
      ...(sent ?? [])
        .filter((part) => !keys.has(partKey(part)))
        .map((part) => ({ ...findAgain(doc.text, part), sent: true })),
      ...(unsent ?? []),
    ])
  }, [id, doc.text, sent, unsent])
  useLayoutEffect(() => () => markParts(id, []), [id])
  useEffect(() => watchParts(() => root.current && light(root.current, partMarks().inChat)), [])

  const internal = (target: EventTarget | null) =>
    target instanceof Element && (root.current?.contains(target) || staysOpen(target))
  // Who writes in the field goes on with the open chat, and sees so by its messages. On a touch
  // screen a panel would take the keyboard away, so there the field stays alone.
  const continues = begun && !(touch && options.chatBeside)
  // Whoever comes to the chat while something new waits in it wants to read it.
  function enter({ target }: SyntheticEvent) {
    const at = target as Element
    // What the assistant does can be looked at while writing in the note.
    if (at.closest('.ai-work-line, .ai-work')) return
    setFocus(true)
    if (!open && (news || (continues && at.closest('.ai-prompt')))) expand(true)
  }
  // The messages can come only after the owner is in the field.
  const known = !isUnknown(page)
  const arrived = useEffectEvent(() => {
    const field = root.current!.querySelector('.ai-prompt')!
    if (!open && continues && field.contains(document.activeElement)) expand(true)
  })
  useLayoutEffect(() => {
    if (known) arrived()
  }, [known])
  function minimize() {
    reference.hide()
    setFocus(false)
    setMenu(false)
    if (!hasDraft) resize(false)
    height.leave()
    onFold?.()
  }
  // The focus can also go to another window, which leaves the chat as it is, or into
  // an embedded page. That shows only once the browser has moved it.
  const leaving = useRef<number>(undefined)
  function leave() {
    window.clearTimeout(leaving.current)
    leaving.current = window.setTimeout(() => {
      if (document.hasFocus() && !internal(document.activeElement)) minimize()
    })
  }
  useEffect(() => () => window.clearTimeout(leaving.current), [])
  // Another chat takes the place of this one. Until then, this one stays, with the focus.
  const inChats = ({ target }: Event) => target instanceof Element && !!target.closest('.chat-list')
  const pointed = useEffectEvent((event: PointerEvent) => {
    if (!internal(event.target) && !inChats(event)) minimize()
  })
  const keepFocus = (event: MouseEvent) => inChats(event) && event.preventDefault()
  const blurred = useEffectEvent(leave)
  useLayoutEffect(() => {
    if (!focused) return
    document.addEventListener('pointerdown', pointed, true)
    document.addEventListener('mousedown', keepFocus, true)
    window.addEventListener('blur', blurred)
    return () => {
      document.removeEventListener('pointerdown', pointed, true)
      document.removeEventListener('mousedown', keepFocus, true)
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
  const classes = [
    'ai-composer',
    (hasDraft || news || working) && 'has-title',
    docked && 'is-docked',
    open && 'is-expanded',
    (focused || (open && !docked)) && 'is-focused',
    writing && 'is-writing',
    over && still && 'is-still',
    over && height.className,
  ]
  return (
    <div
      ref={root}
      tabIndex={-1}
      className={classes.filter(Boolean).join(' ')}
      style={over ? height.style : undefined}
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
        // The chat that it leads to takes this place.
        if (chatAt((event.target as Element).closest('a')?.getAttribute('href'))) return reference.hide()
        const part = !(event.target as Element).closest('.ai-attached-remove') && partAt(event.target)
        if (!part) return
        press(part)
        showPart(options.editor.current, part, options.onError, () => {
          const image = root.current!.querySelector<HTMLImageElement>(`[data-part='${partKey(part)}'] img`)
          if (image) zoom(image)
          return !!image
        })
      }}
      onPointerOver={({ pointerType, target }) => {
        const part = partAt(target)
        if (pointerType !== 'touch' && (part || !reference.isKept())) lightOnPage(part && partKey(part))
      }}
      onPointerLeave={() => reference.isKept() || lightOnPage()}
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
        if (event.key === 'Escape' && !event.defaultPrevented && !forInputMethod(event) && !menu) {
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
          work={
            working && {
              pending: working,
              listed: isListed,
              list: (open) => list(open ? answerId(working) : ''),
              openChat: () => input.current?.focus({ preventScroll: true }),
            }
          }
          size={over ? height : undefined}
          onMenu={setMenu}
        />
      )}
      {!open && work.shown && (
        <div
          className="ai-work"
          ref={work.ref}
          inert={work.inert}
          onMouseDown={(event) => event.preventDefault()}
        >
          <WorkList pending={work.shown} entries={options.vault.entries} />
        </div>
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
            items={items}
            sent={pending?.user}
            latest={!pending}
            {...{ doc, options, folds, actions }}
          />
          {pending && (
            <Activity
              chat
              {...{ pending, folds, doc, options }}
              parts={items.flatMap(({ passages = [] }) => passages)}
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
      {over && begun && height.handle}
    </div>
  )
}
