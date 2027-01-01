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
import { errorMessage } from '../lib/errors'
import { findAgain, findParts, matches, noteOfPart, partKey, type Quoted } from '../markdown/passages'
import { forInputMethod } from '../ui/inputMethod'
import { useTouch } from '../ui/typing'
import { useExit } from '../ui/useExit'
import { noteName } from '../vault/paths'
import { label } from '../vault/titles'
import { ChatHeader } from './header/ChatHeader'
import { NotEdited } from './answer/Edits'
import { zoom } from '../editor/media/lightbox'
import { Failure } from './answer/Failure'
import { folderIcon } from './header/FolderContextMenu'
import { isBlank, type Written } from './message/drafts'
import { focusWithoutKeyboard } from './field/focusWithoutKeyboard'
import { Activity, Messages } from './answer/Messages'
import type { ChatActions } from './answer/MessageTools'
import { unavailable } from './state/models'
import { markOpenLinks } from './state/openLinks'
import { chatOf, folderOf, isNew, openNote } from './state/ownChat'
import {
  answerId,
  chatEnd,
  chatPending,
  conversation,
  failure,
  isUnknown,
  isUnread,
  occupied,
} from './state/pageState'
import { joinParts, light, partAt, showPart } from './message/parts'
import { Prompt } from './Prompt'
import { staysOpen } from './state/staysOpen'
import { waits } from './state/steps'
import type { Surface } from './state/types'
import { useApartChat } from './header/useApartChat'
import { useChatHeight } from './useChatHeight'
import { useFollowLog } from './answer/useFollowLog'
import { useProject } from './header/useProject'
import { useReferencePreview } from './message/useReferencePreview'
import { useVersionPlace } from './useVersionPlace'
import { shownChat } from './state/versions'
import { WorkList } from './answer/Work'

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
  /** Leaves only the button for the chat. */
  minimize: () => void
  close: () => void
}

/**
 * A chat with its prompt, floating over the note or docked: beside a note, which can be another one
 * than its own, or on the whole page.
 */
export function Composer(props: Props) {
  const { book, page, doc, options, expanded, expand, still, onFold, move, close, input } = props
  const { id } = doc
  const note = openNote(options)
  const root = useRef<HTMLDivElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [menu, setMenu] = useState(false)
  // Opening a header control while folded (like the chat or model menu) keeps the
  // conversation closed until the prompt is entered or a control explicitly opens it.
  const [quiet, setQuiet] = useState(false)
  const [writing, resize] = useState(false)
  const height = useChatHeight(log, options)
  const reference = useReferencePreview(root, options.vault, id, note)
  const docked = !!options.chatHost
  const touch = useTouch()
  const apart = options.own ?? options.beside
  useApartChat(book, id, page, options, apart)
  const focused = focus || menu
  const pending = chatPending(page)
  // A question to the owner shows without a click, or nobody would know that the assistant waits.
  const open = docked || (((focused && !quiet) || !!pending?.question) && expanded)
  const openRef = useRef(open)
  openRef.current = open
  const refocusPrompt = useRef(false)
  function show(value: boolean) {
    setQuiet(!value)
    // Picking "New chat" from a folded header menu keeps the chat folded, ready to type.
    if (!value && !openRef.current) refocusPrompt.current = true
    expand(value)
  }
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
    let lastHeight = -1
    const update = () => {
      const height = element.offsetHeight
      if (height === lastHeight) return
      lastHeight = height
      area.style.setProperty('--bottom-space', `${height + 34}px`)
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
  const hasMessages = items.length > 0
  const begun = hasMessages || !!failed
  const noticeOnly = !hasMessages && !missed && !!(failed || error)
  const over = open && !docked
  const general = !!chatOf(id)
  const folder = folderOf(id, options.vault.entries)
  const project = useProject(options, folder)
  const ownProject = project.own
  const widerCount = project.projects.length - (ownProject ? 1 : 0)

  // The page shows what the unsent message points at. Once someone has seen the chat, it also shows
  // that of the last message, and a part that was pressed.
  const [seen, setSeen] = useState(open)
  if (open && !seen) setSeen(true)
  const [pressed, press] = useState<Passage>()
  const last = seen ? items.findLast(({ author }) => author === 'user')?.passages : undefined
  const sent = useMemo(() => joinParts(last, pressed && [pressed]), [last, pressed])
  const opened = note?.id ?? ''
  const text = note?.text ?? ''
  useLayoutEffect(() => {
    const keys = new Set(unsent?.map(partKey))
    const before = (sent ?? []).filter((part) => !keys.has(partKey(part)))
    // Those of other notes are not on this page.
    const isHere = (part: Passage) => (noteOfPart(part, id) ?? opened) === opened
    markParts(opened, [
      ...findParts(before.filter(isHere), id, { id: opened, text }).map((part) => ({ ...part, sent: true })),
      ...(unsent ?? []).filter(isHere),
    ])
  }, [id, opened, text, sent, unsent])
  useLayoutEffect(() => () => markParts(opened, []), [opened])
  useEffect(() => watchParts(() => root.current && light(root.current, partMarks().inChat)), [])
  // After each change of the messages, also of the one that grows.
  useLayoutEffect(() => {
    if (log.current) markOpenLinks(log.current, note?.id ?? options.file, options.vault.entries)
  })

  /** Shows a part that is not on this page in its own, with the chat beside it. */
  async function showElsewhere(part: Passage) {
    const { file, page, place, frame, quote } = part
    const { entries, read } = options.vault
    try {
      if (file) {
        if (!entries.some((entry) => entry.id === file && !entry.deleted))
          throw new Error('This file is gone.')
        return options.openBeside(file, {
          anchor: page && `page=${page}`,
          place: { words: quote || undefined, place, frame },
        })
      }
      const other = noteOfPart(part, id)!
      const { text } = await read(other)
      const { from, to } = findAgain(text, part)
      const isThere = matches(text, { from, to, quote })
      options.openBeside(other, isThere ? { anchor: from, to } : undefined)
      if (!isThere) options.onError('This text has changed since you selected it.')
    } catch (error) {
      options.onError(errorMessage(error))
    }
  }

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
    if (!open && at.closest('.ai-header, .ai-menu, .ai-model-menu')) {
      setQuiet(true)
      return
    }
    setQuiet(false)
    if (!open && (news || (continues && at.closest('.ai-prompt')))) expand(true)
  }
  // The messages can come only after the owner is in the field.
  const known = !isUnknown(page)
  const arrived = useEffectEvent(() => {
    const field = root.current!.querySelector('.ai-prompt')!
    if (!open && continues && field.contains(document.activeElement)) {
      setQuiet(false)
      expand(true)
    }
  })
  useLayoutEffect(() => {
    if (known) arrived()
  }, [known])
  function minimize() {
    reference.hide()
    setFocus(false)
    setMenu(false)
    setQuiet(false)
    if (!hasDraft) resize(false)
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
  function resend(message: ChatMessage, written: Written = message) {
    const { messages } = version!
    const after = messages[messages.indexOf(message) - 1]?.id ?? ''
    void book.again(id, message, written, after)
    // The button that was pressed goes away.
    focusWithoutKeyboard(input.current)
  }
  const free = !page.pending && !unavailable(options)
  const actions: ChatActions = {
    book,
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
    over && hasMessages && height.className,
  ]
  return (
    <div
      ref={root}
      tabIndex={-1}
      className={classes.filter(Boolean).join(' ')}
      style={over && hasMessages ? height.style : undefined}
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
        const large = () => {
          const image = root.current!.querySelector<HTMLImageElement>(`[data-part='${partKey(part)}'] img`)
          if (image) zoom(image)
          return !!image
        }
        if ((noteOfPart(part, id) ?? opened) === opened && note)
          showPart(options.editor.current, part, options.onError, large)
        else if (!part.file || !large()) void showElsewhere(part)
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
      <ChatHeader
        {...{ book, page, doc, options, input, docked, move, close }}
        expand={show}
        refocus={() => {
          const should = openRef.current || refocusPrompt.current
          refocusPrompt.current = false
          if (should) focusWithoutKeyboard(input.current)
        }}
        minimize={props.minimize}
        read={news && !open ? () => focusWithoutKeyboard(input.current) : undefined}
        work={
          working && {
            pending: working,
            listed: isListed,
            list: (open) => list(open ? answerId(working) : ''),
            openChat: () => input.current?.focus({ preventScroll: true }),
          }
        }
        maximize={
          options.maximizeChat
            ? () =>
                options.maximizeChat!({
                  id: chatOf(id) ?? page.conversationId ?? crypto.randomUUID(),
                  documentId: general ? undefined : id,
                  folder: folder ? true : undefined,
                })
            : undefined
        }
        onMenu={setMenu}
      />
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
        <div className={noticeOnly ? 'ai-log is-notice' : 'ai-log'} ref={log}>
          {docked && !chat && !pending && (apart?.fresh || !isUnknown(page)) && (
            <div className="ai-chat-empty">
              {general && !isNew(page, apart) ? (
                <p role="status">{page.historyError || 'Chats need a connection'}</p>
              ) : folder ? (
                <>
                  <span className="ai-empty-glyph" aria-hidden="true">
                    {folderIcon(folder, options.vault.entries, options.vault, 24)}
                  </span>
                  <strong>Chat in {label(folder)}</strong>
                  <p>
                    {!options.session.ai.configured ? (
                      'Connect an AI provider to send messages.'
                    ) : ownProject ? (
                      <>
                        Follows{' '}
                        <button
                          type="button"
                          className="ai-inline-link"
                          onClick={() => options.openBeside(ownProject.id)}
                        >
                          Project.md
                        </button>
                        {widerCount > 0 &&
                          ` and ${widerCount} wider ${widerCount === 1 ? 'project' : 'projects'}`}
                        . New notes go into {folder.path}/.
                      </>
                    ) : (
                      <>
                        Works in {folder.path}/
                        {widerCount > 0
                          ? ` and follows ${widerCount} wider ${widerCount === 1 ? 'project' : 'projects'}`
                          : ''}
                        .{' '}
                        {project.make && (
                          <>
                            <button
                              type="button"
                              className="ai-inline-link"
                              onClick={() => void project.make!()}
                            >
                              Make a project
                            </button>{' '}
                            for folder instructions.
                          </>
                        )}
                      </>
                    )}
                  </p>
                </>
              ) : (
                <>
                  <MessageCircle size={24} />
                  <strong>
                    {general ? 'New chat' : `Chat about ${opened === id ? 'this note' : noteName(doc.path)}`}
                  </strong>
                  <p>
                    {!options.session.ai.configured
                      ? 'Connect an AI provider to send messages.'
                      : general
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
            <Failure {...{ failed, error }} waits={occupied(page)} goOn={(run) => void book.goOn(id, run)} />
          )}
        </div>
      )}
      <Prompt
        {...props}
        expand={show}
        root={root}
        focused={focused}
        writing={writing}
        resize={resize}
        onMenu={setMenu}
      />
      {over && hasMessages && height.handle}
    </div>
  )
}
