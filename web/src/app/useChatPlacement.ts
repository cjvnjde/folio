import { useEffect, useEffectEvent, useState, type RefObject } from 'react'
import type { Entry } from '../api'
import type { AssistantHandle } from '../assistant/state/types'
import { joinNotes, useChatNotes } from '../chats/useChatNotes'
import type { ChatPlace, OwnChats } from '../chats/useOwnChat'
import { keepState } from '../sync/appState'
import { useAppState } from '../sync/useAppState'
import { findPage } from '../vault/address'
import type { Preferences } from './preferences'
import type { OpenOptions, PageNavigation } from './usePageNavigation'
import { usePanels } from './usePanels'
import type { Screen } from './useScreen'
import { useShownPanels } from './useShownPanels'

/** Whether the chat of a note has its place at the right, on all devices. */
const besideKey = (note = '') => `beside:${note}`

/**
 * Where the chat is, and the panels around the page, because one of them is its place. The chat of
 * a note is over this note, or in the panel once the owner has moved it there. Another one can stay
 * in the panel while the owner goes from note to note, and every chat can have the whole page. A
 * small screen has the sheet instead of all but the last.
 */
export function useChatPlacement({
  pages: { doc, item, chat: page, open, openOver },
  chats: { own, beside, closing, keepBeside, open: maximize },
  entries,
  prefs,
  update,
  screen,
  assistant,
  refocus,
  onOpenBesideTab,
}: {
  pages: Pick<PageNavigation, 'doc' | 'item' | 'chat' | 'open' | 'openOver'>
  chats: Pick<OwnChats, 'own' | 'beside' | 'closing' | 'keepBeside' | 'open'>
  entries: Entry[]
  prefs: Preferences
  update: (change: Partial<Preferences>) => void
  screen: Screen
  assistant: RefObject<AssistantHandle | null>
  /** Gives the focus back to the note. */
  refocus: () => void
  /** Ensures a chat-opened note opens in a new workspace tab alongside the current one. */
  onOpenBesideTab?: (before?: string) => void
}) {
  const { small } = screen
  const chatNotes = useChatNotes(
    (own ?? beside)?.id ?? '',
    entries,
    !!beside && !closing,
    item && !item.deleted ? item.id : undefined,
  )
  // The chat of a note is over it, until the owner moves this one to the right.
  const [movedBeside, moveBeside] = useAppState(besideKey(doc?.id), (kept) => kept === true)
  const chatBeside = small || !!beside || movedBeside
  const panels = usePanels({ doc, chatBeside, chatStays: !!beside, prefs, update, screen, refocus })
  const { side } = panels
  const shown = useShownPanels(panels, {
    small,
    hasNote: !!doc || !!beside,
    noteKey: doc?.id ?? (beside ? item?.id || 'beside' : ''),
  })
  // It leaves together with its panel, which would show the chat of the note otherwise.
  const isGone = closing && !shown.chatHost
  const leave = useEffectEvent(() => keepBeside(undefined))
  useEffect(() => {
    if (isGone) leave()
  }, [isGone])

  // The open chat of the note, which the assistant tells.
  const [noteChat, onNoteChat] = useState('')
  // The one that the owner sees, wherever that is.
  const shownChat: ChatPlace | undefined =
    own ?? beside ?? (doc && noteChat ? { id: noteChat, documentId: doc.id } : undefined)

  /** Gives the panel back to the chat of the open note. */
  const letGo = () => keepBeside(undefined)
  /** A page took over the screen. It comes with its own chat if the owner left one for it. */
  function onOpened(leftChat?: boolean) {
    panels.makeRoom()
    if (leftChat) letGo()
  }
  /** Closes the topmost panel, and lets a chat go that stayed there. False when there is none. */
  function closeTop() {
    const closes = side === 'Chat' && !small
    if (!panels.closeTop()) return false
    if (closes) beside?.close()
    return true
  }
  /** A chat was deleted. It can't stay beside the notes. */
  function onRemoved(id: string) {
    if (beside?.id !== id) return
    beside.close()
    if (side === 'Chat') panels.showSide(null)
  }

  /** Opens a chat where it belongs: with its note, or on the whole page without one. */
  function show({ id, documentId, folder }: ChatPlace) {
    const isFolder =
      !!folder || (!!documentId && entries.find((entry) => entry.id === documentId)?.kind === 'folder')
    if (!documentId || isFolder) return void maximize({ id, documentId, folder: isFolder || undefined })
    const opened = open(documentId, { focus: false })
    void opened.then((is) => is && letGo())
    assistant.current?.showConversation(documentId, id, opened)
  }
  /**
   * Opens a page beside a chat in the panel, on its own page, or in the sheet. A chat floating
   * over its note belongs to that note, so links from it simply open the target page.
   */
  async function openBeside(id: string, place: OpenOptions = {}, chat = shownChat): Promise<boolean> {
    const stays = chat && (own || (chatBeside && !beside)) && id !== item?.id
    const before = item?.id
    // A small screen has no place beside a file.
    const alone = small && entries.find((entry) => entry.id === id)?.kind === 'asset'
    if (beside && id !== before) onOpenBesideTab?.(before)
    if (!stays || alone) return open(id, beside ? { ...place, focus: false } : place)
    onOpenBesideTab?.(before)
    if (!(await open(id, { ...place, focus: false }))) return false
    if (before) joinNotes(chat.id, before)
    keepBeside({ id: chat.id, documentId: chat.documentId, folder: chat.folder })
    if (small) return true
    panels.showSide('Chat')
    if (place.find === undefined) assistant.current?.write(id)
    return true
  }
  /** Follows a link of a chat. Those of a note stay over it, and so do files that show over a note. */
  function follow(target: string, anchor?: string, words?: string) {
    if (openOver(target, anchor, words)) return
    void openBeside(findPage(target, entries)?.id ?? target, {
      anchor,
      place: words ? { words } : undefined,
    })
  }
  /** Takes a note out of those of the chat beside it. The next one opens in place of the open one. */
  async function leaveNote(id: string) {
    const { notes } = chatNotes
    const at = notes.findIndex((entry) => entry.id === id)
    const next = notes[at + 1] ?? notes[at - 1]
    if (id !== item?.id || !next || (await open(next.id, { focus: false }))) chatNotes.leave(id)
  }

  const unfold = () => {
    if (prefs.chatMinimized) update({ chatMinimized: false })
  }
  function moveChat(beside: boolean) {
    letGo()
    moveBeside(beside)
    // The chat takes the focus along, so closing the panel doesn't give it to the note.
    if (beside) panels.showSide('Chat')
    else if (side === 'Chat') update({ side: null })
  }
  // Only a note has its own chat over it.
  const move = small || !doc || (beside && beside.documentId !== doc.id) ? undefined : moveChat

  const subject = page?.documentId
    ? entries.find((entry) => entry.id === page.documentId && !entry.deleted)
    : undefined
  const ownNote = own && !own.folder && subject?.kind === 'note' ? subject.id : undefined
  // From the whole page to its note, where it has its place from then on.
  function backToNote(chat: string, note: string, beside: boolean) {
    keepState(besideKey(note), beside)
    letGo()
    unfold()
    const opened = open(note, { focus: false })
    if (beside) void opened.then((is) => is && panels.showSide('Chat'))
    assistant.current?.showConversation(note, chat, opened)
  }
  const last = own && !small ? (chatNotes.last?.id ?? ownNote) : undefined
  const goBeside =
    own && last
      ? () => (last === ownNote ? backToNote(own.id, last, true) : void openBeside(last))
      : undefined
  const goOver = own && ownNote && !small ? () => backToNote(own.id, ownNote, false) : undefined

  /** Shows the chat in its panel, also if it was minimized. */
  function showPanel() {
    unfold()
    panels.showSide('Chat')
  }
  /** Puts a chat, or else the one that shows, where the assistant was asked to. */
  function place(where: 'beside' | 'over' | 'fullscreen' | 'minimized', chat = shownChat) {
    if (where === 'minimized') {
      update({ chatMinimized: true })
      if (side === 'Chat') panels.showSide(null)
      assistant.current?.collapse()
      return
    }
    unfold()
    if (where === 'fullscreen') {
      if (!small && chat) void maximize(chat)
    } else if (where === 'over') {
      if (goOver) goOver()
      else move?.(false)
    } else if (goBeside) goBeside()
    else if (move) move(true)
    else panels.showSide('Chat')
  }

  return {
    panels,
    shown,
    /** The chat that has the whole page, with the ways back to a note. */
    own: own && { ...own, goBeside, goOver },
    /** The note or folder of that one. */
    subject,
    /** The chat that stays at the right, whatever note is open. */
    beside,
    /** What was opened from that one. */
    notes: beside ? chatNotes.notes : undefined,
    noteChat,
    onNoteChat,
    /** Whether the place of the chat is the panel or the sheet, and not over the note. */
    chatBeside,
    /** Whether something else is open in that place. */
    isCovered: (!!side && side !== 'Chat') || (small && (panels.tree || panels.outline)),
    /** Whether its field is below the note. Another file only has the place beside it. */
    isBelow: prefs.ai.enabled && !page && !prefs.chatMinimized && side !== 'Chat' && item?.kind !== 'asset',
    /** Moves the chat of the note into the panel, or over the note. Not set if it can't. */
    move,
    /** Gives a chat the whole page. A small screen has only the sheet. */
    maximize: small ? undefined : (chat: ChatPlace) => void maximize(chat),
    show,
    showPanel,
    place,
    openBeside,
    follow,
    leaveNote,
    forgetChatNote: (id: string) => chatNotes.leave(id),
    letGo,
    onOpened,
    closeTop,
    onRemoved,
  }
}
