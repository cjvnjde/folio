import {
  forwardRef,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { Thread } from '../api'
import { TypingTools } from '../editor/insert/TypingTools'
import { useOpenFile } from '../editor/parts/fullView'
import { errorMessage } from '../lib/errors'
import { anchor, matches, type Quoted, type SourceRange } from '../markdown/passages'
import { pullsSheet } from '../ui/Sheet'
import { useTouch, useTouchTyping } from '../ui/typing'
import { smallScreen } from '../ui/useMediaQuery'
import { useStableCallback } from '../ui/useStableCallback'
import { Book } from './run/book'
import { ChatBubble } from './ChatBubble'
import { Composer } from './Composer'
import { Elsewhere } from './Elsewhere'
import { focusWithoutKeyboard } from './field/focusWithoutKeyboard'
import { keyOf, openNote, pageOf, useSubject } from './state/ownChat'
import { chatPending, isUnread } from './state/pageState'
import { samePart } from './message/parts'
import { PassageToolbar } from './PassageToolbar'
import { Threads } from './comments/Threads'
import { OwnChatView } from './OwnChatView'
import { staysOpen } from './state/staysOpen'
import type { AssistantHandle, AssistantProps } from './state/types'
import { useSettledSelection } from './useSettledSelection'
import { Doing, Step } from './answer/Work'
import './assistant.css'

/**
 * The chat, and the comments and the passage actions of the open note. The chat is mostly one of
 * this note too, but another one can stay beside it. The rest of the app asks for all of them
 * through its handle.
 */
const Assistant = forwardRef<AssistantHandle, AssistantProps>(function Assistant(props, ref) {
  // Nobody sees what is selected in the note while a file covers it.
  const over = !!useOpenFile()
  const options = over && props.selection ? { ...props, selection: null, rect: null } : props
  const { vault, selection, rect, commentsHost, chatHost, chatBeside, editor, own, beside, file } = options
  const doc = openNote(options)
  const id = doc?.id ?? ''
  const [book] = useState(() => new Book(options))
  const page = useSyncExternalStore(book.subscribe, () => book.get(id))
  const apart = own ?? beside
  const key = apart ? pageOf({ documentId: apart.documentId, conversationId: apart.id }) : id
  const chat = useSyncExternalStore(book.subscribe, () => book.get(key))
  const chatOwner = useSubject(key, options)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLElement>(null)
  const insertPart = useRef<((part: Quoted) => void) | null>(null)
  const pendingPart = useRef<Quoted | null>(null)
  const focusOnRestore = useRef(false)
  // Whether the conversation shows over the note. It can't while its place is beside it.
  const [unfolded, unfold] = useState(false)
  const expanded = unfolded && !chatBeside
  // Whether it came from elsewhere, such as the list of chats. Only what is opened at its field
  // grows out of it.
  const [still, keepStill] = useState(false)
  const [active, activate] = useState<string | null>(null)
  const [moving, reattach] = useState<Thread | null>(null)
  const [bounds, setBounds] = useState<DOMRect | null>(null)
  const enabled = options.preferences.enabled
  const { typing, covered: keyboard, pushed, leave } = useTouchTyping()
  const touch = useTouch()
  // Open local drafts immediately. Refresh history when a new or restored
  // note is also available to the server, including after reconnecting.
  const available = !!doc?.revision && !vault.restoring && vault.online && !vault.expired
  const { settled, dismissed, dismiss } = useSettledSelection(id, doc?.text, selection)
  const room = !!bounds && bounds.width >= 780 && !commentsHost && !chatHost
  // Comments are AI threads; they're off with AI.
  const floating = enabled && room && (!!active || !!doc?.threads.some((t) => t.status === 'open'))
  const wasFloating = useRef(false)

  useLayoutEffect(() => {
    book.props = options
    book.chat = key
  })
  useLayoutEffect(() => book.connect(), [book])
  useEffect(() => {
    window.addEventListener('pagehide', book.debts.close)
    return () => window.removeEventListener('pagehide', book.debts.close)
  }, [book])
  const connected = vault.checked && vault.online && !vault.expired
  useEffect(() => {
    if (connected) void book.debts.settle().catch(() => {})
  }, [book, connected])
  const restore = useEffectEvent(() => {
    if (!focusOnRestore.current) return
    focusOnRestore.current = false
    if (pendingPart.current) insertPart.current?.(pendingPart.current)
    pendingPart.current = null
    // An answer is there to be read first.
    if (isUnread(chat)) focusWithoutKeyboard(input.current)
    else input.current?.focus({ preventScroll: true })
  })
  const hidden = options.minimized || !!own || (!!options.chatOpen && !chatHost)
  useLayoutEffect(() => {
    if (!hidden) restore()
  }, [hidden])
  // The assistant asks the owner something, and waits. A panel doesn't come over what the
  // owner writes or has open there.
  const covered = chatBeside && !chatHost && (typing || options.chatCovered)
  const question = covered ? undefined : chatPending(chat)?.question?.id
  const answerQuestion = useEffectEvent(() => {
    if (options.minimized) options.setMinimized(false)
    if (chatBeside) options.showChat()
    else unfold(true)
  })
  useLayoutEffect(() => {
    if (question) answerQuestion()
  }, [question])
  useLayoutEffect(() => {
    if (!enabled) book.stop()
    unfold(false)
    keepStill(false)
  }, [book, id, enabled])
  useLayoutEffect(() => {
    void book.open(id)
  }, [book, id, enabled, available])
  useLayoutEffect(() => {
    if (doc) book.follow(doc)
  }, [book, doc])
  const leaveNote = useEffectEvent((note: string) => dropEmpty(note))
  useLayoutEffect(() => {
    activate(null)
    reattach(null)
    return () => leaveNote(id)
  }, [id])
  // Without a note there is no layer to measure, so this starts again with each note.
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
    // A chat on a page of its own has no layer over a note.
    const style = (root.current ?? own?.host)?.closest<HTMLElement>('.workspace')?.style
    style?.setProperty('--keyboard', `${keyboard}px`)
    style?.setProperty('--pushed', `${pushed}px`)
  }, [id, own?.host, keyboard, pushed])
  const { watch } = vault
  const seen = useEffectEvent(() => {
    void book.refresh(id)
    if (key !== id) void book.refresh(key)
  })
  // Another device can write in the same chat, and a chat gets its name after a while.
  useEffect(() => (enabled ? watch('chats', () => seen()) : undefined), [enabled, watch])
  const aiChanged = useEffectEvent(() => {
    book.clearErrors()
    seen()
  })
  useEffect(() => (enabled ? watch('ai', () => aiChanged()) : undefined), [enabled, watch])
  const news = useSyncExternalStore(book.subscribe, () => book.news(own ? '' : key).join(' '))
  const tellNews = useEffectEvent(() => options.onNews(news ? news.split(' ') : []))
  useEffect(() => tellNews(), [news])
  const { onNoteChat } = options
  const opened = (!own && (chatHost || expanded) && (beside?.id ?? chat.conversationId)) || ''
  useEffect(() => onNoteChat(opened), [opened, onNoteChat])
  const { comments, inputs } = page.drafts
  const unsent = comments.filter((t) => inputs[t.id]?.text.trim() && (commentsHost || t.id !== active)).length
  const { onUnsent } = options
  useEffect(() => onUnsent(unsent), [unsent, onUnsent])
  // Who opens a conversation wants to write in it. The note or the panel may still be on its
  // way, or the panel may still have to go. It is there as soon as they are, so that the field
  // doesn't show alone before.
  const [toWrite, writeIn] = useState<{ note: string; still?: boolean } | null>(null)
  useLayoutEffect(() => {
    if (!toWrite || toWrite.note !== (id || file) || hidden || chatBeside !== !!chatHost) return
    writeIn(null)
    unfold(true)
    keepStill(!!toWrite.still)
    // A touch keyboard would cover what is there to read. Over the note, the conversation
    // shows only while the chat has the focus.
    if (!touch) input.current?.focus({ preventScroll: true })
    else if (!chatBeside) focusWithoutKeyboard(input.current)
  }, [toWrite, id, file, chatHost, chatBeside, hidden, touch])
  // The field of a new chat beside the note is another one.
  const isFresh = !!beside?.fresh
  useEffect(() => {
    if (isFresh && !touch) input.current?.focus({ preventScroll: true })
  }, [key, isFresh, touch])
  const showComments = useEffectEvent(() => options.showComments())
  useLayoutEffect(() => {
    if (wasFloating.current && !room && active && !commentsHost && !chatHost) showComments()
    wasFloating.current = floating
  }, [room, floating, active, commentsHost, chatHost])
  const leaveThread = useEffectEvent((event: Event) => {
    // Safari drops a tap when a button appears while the finger is down, such as "Add comment"
    // once no comment is open. A tap has a mousedown after it, and a swipe has none.
    if ((event as PointerEvent).pointerType === 'touch') return
    // A mouse that pulls the sheet is like a swipe.
    if (pullsSheet(event)) return
    const { target } = event
    // Another comment would move while it is pressed, and the click would miss it. It takes
    // the place of this one once it is clicked.
    if (target instanceof Element && !target.closest('.ai-card') && !staysOpen(target)) deactivate()
  })
  useEffect(() => {
    if (!active) return
    const events = ['pointerdown', 'mousedown', 'focusin']
    for (const type of events) document.addEventListener(type, leaveThread, true)
    return () => {
      for (const type of events) document.removeEventListener(type, leaveThread, true)
    }
  }, [active])

  function dropEmpty(note = id) {
    const { drafts, running } = book.get(note)
    if (
      active &&
      !running.some(({ threadId }) => threadId === active) &&
      !drafts.inputs[active]?.text.trim() &&
      !book.dictation.holds(active) &&
      drafts.comments.some((t) => t.id === active)
    )
      book.discard(note, active)
  }
  function deactivate() {
    dropEmpty()
    activate(null)
  }
  // Shows the conversation in its place, or folds what is over the note.
  function expand(value: boolean) {
    unfold(value)
    if (!value || !chatBeside || chatHost) return
    writeIn({ note: id })
    options.showChat()
  }
  function collapse() {
    expand(false)
    if (chatHost) options.hideChat()
    deactivate()
    reattach(null)
    dismiss(selection)
  }
  function reveal(key: string, side = false) {
    if (key !== active) dropEmpty()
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
    // A picture can get a comment while words are selected.
    dismiss(selection ?? range)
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
      if (chatBeside && !chatHost) options.showChat()
    } else input.current?.focus({ preventScroll: true })
  }
  // Opens the conversation in its place, wherever the owner comes from.
  function showChatOf(note: string, still = false) {
    if (options.minimized) options.setMinimized(false)
    if (chatBeside) options.showChat()
    writeIn({ note, still })
  }
  const showStill = useStableCallback((note: string) => showChatOf(note, true))
  function compose(passage: Quoted | null) {
    if (!enabled) return
    if (!doc) {
      // Shapes of a canvas that is open beside the chat.
      if (passage) insertPart.current?.(passage)
      return input.current?.focus({ preventScroll: true })
    }
    // Also when it is a picture that goes into the chat, and words are selected.
    dismiss(selection ?? passage)
    deactivate()
    if (commentsHost && window.matchMedia(smallScreen).matches) options.hideComments()
    if (passage) {
      if (options.minimized) pendingPart.current = passage
      else insertPart.current?.(passage)
    }
    focusChat()
  }
  useImperativeHandle(ref, () => ({
    compose,
    comment,
    commentMedia(range, create) {
      if (!enabled) return
      if (create) return comment(range)
      if (!doc || !matches(doc.text, range)) return
      const existing = doc.threads.find((t) => t.status === 'open' && samePart(t, range))
      dismiss(selection)
      reveal(existing?.id ?? book.newThread(doc, range))
    },
    showThread(key) {
      const thread = doc?.threads.find((t) => t.id === key)
      if (thread) select(thread)
    },
    async showConversation(noteId, conversationId, opened) {
      book.selectChat(noteId, conversationId)
      if (opened) {
        void book.load(noteId)
        writeIn({ note: noteId, still: true })
        if (!(await opened)) return writeIn((other) => (other?.note === noteId ? null : other))
      }
      // The place of the chat is known only now.
      showStill(noteId)
    },
    write: showStill,
    forget: ({ id: chat, documentId }) => book.forget(documentId ?? keyOf(chat), chat),
    collapse,
  }))

  const elsewhere =
    enabled &&
    options.workHost &&
    createPortal(<Elsewhere {...{ book, options }} shown={key} />, options.workHost)
  // The chat stays beside a note that opens from it.
  const chatOptions = { ...options, onLink: options.onChatLink }
  const ownChat = enabled && own && <OwnChatView {...{ book, own, input }} options={chatOptions} />
  const pending = chatPending(chat)
  const composer =
    enabled &&
    !own &&
    (options.minimized ? (
      <ChatBubble page={chat} open={focusChat} />
    ) : (
      <Composer
        {...{ book, page: chat, doc: chatOwner, options: chatOptions }}
        key={key}
        input={input}
        insertPart={insertPart}
        expanded={expanded}
        expand={expand}
        still={still}
        onFold={() => keepStill(false)}
        move={
          options.moveChat && doc && (!beside || beside.documentId === doc.id)
            ? (beside) => {
                unfold(!beside)
                writeIn({ note: id })
                options.moveChat!(beside)
              }
            : undefined
        }
        minimize={() => {
          options.setMinimized(true)
          collapse()
          refocus()
        }}
        close={() => {
          collapse()
          beside?.close()
          refocus()
        }}
      />
    ))
  if (!doc)
    return (
      <>
        {ownChat}
        {elsewhere}
        {/* A file that is no note has only the place beside it. */}
        {beside && chatHost && createPortal(composer, chatHost)}
      </>
    )
  async function attach(range: SourceRange) {
    if (!moving || !doc || !matches(doc.text, range)) return
    const thread = doc.threads.find((t) => t.id === moving.id)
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
  const threads = (
    <Threads
      {...surface}
      key={`threads-${id}`}
      comment={comment}
      active={active}
      select={select}
      floating={floating}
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
    !(dismissed && samePart(dismissed, selection)) &&
    selection
  // On touch, the handles and the phone's own menu are around the text. The
  // actions stay out of their way, in the bar at the bottom.
  const docked = touch && passage
  const show = !touch && settled && passage
  const formats = (passage && editor.current?.formats()) || []
  const colors = (passage && editor.current?.colors?.()) || { text: '', highlight: '' }
  return (
    <div
      className={`ai-layer${typing ? ' is-typing' : ''}${docked ? ' is-selecting' : ''}`}
      ref={root}
      onFocusCapture={(event) => {
        if (event.target.closest('.ai-composer')) dismiss(selection)
      }}
    >
      {elsewhere}
      {chatHost ? createPortal(composer, chatHost) : !options.chatOpen && composer}
      <TypingTools
        editor={editor}
        typing={typing}
        work={
          enabled && pending
            ? {
                line: (
                  <>
                    <Doing pending={pending} />
                    <Step pending={pending} />
                  </>
                ),
                open() {
                  leave()
                  showChatOf(id)
                },
              }
            : undefined
        }
        news={enabled && isUnread(chat)}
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
                colors,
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
        <PassageToolbar
          {...{ editor, rect, bounds, formats, colors }}
          reattach={
            moving ? { attach: () => void attach(selection), cancel: () => reattach(null) } : undefined
          }
          assist={
            enabled
              ? {
                  chat: () => compose(selection),
                  comment: () => comment(selection),
                }
              : undefined
          }
        />
      )}
    </div>
  )
})

export default Assistant
