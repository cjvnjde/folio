import { useState } from 'react'
import { flushSync } from 'react-dom'
import type { Document } from '../api'
import type { RightPanel } from './panels'
import type { Preferences } from './preferences'
import type { Screen } from './useScreen'

export interface Panels {
  // The file tree.
  tree: boolean
  showTree: (value: boolean) => void
  side: RightPanel | null
  showSide: (kind: RightPanel | null) => void
  // The contents of the note.
  outline: boolean
  showOutline: (value: boolean) => void
  // Closes what covers the page of a small screen, for a page that just opened.
  makeRoom: () => void
  // Closes what the sheet of a small screen shows.
  closeSheet: () => void
  // Closes the topmost panel. False when there is none.
  closeTop: () => boolean
}

/** Which panels are open around the page. */
export function usePanels({
  doc,
  chatBeside,
  chatStays = false,
  prefs,
  update,
  screen: { small, narrow },
  refocus,
}: {
  doc: Document | null
  // Whether the chat of this note has its place at the right. A small screen has it in the sheet.
  chatBeside: boolean
  // Whether a chat stays there, whatever is open.
  chatStays?: boolean
  prefs: Preferences
  update: (change: Partial<Preferences>) => void
  screen: Screen
  // Gives the focus back to the note.
  refocus: () => void
}): Panels {
  // A small screen starts without the tree, whatever the preference says. A window that was
  // small can still have it open.
  const [opened, setDrawer] = useState(false)
  const drawer = small && opened
  // There, the contents cover the note as well, so they are open for a moment only.
  const [sheet, setSheet] = useState(false)
  // Remembers when the user explicitly closed the docked chat for the current note.
  const [chatClosedFor, setChatClosedFor] = useState<string | null>(null)
  // A narrow window has room for the tree or a panel. Once the owner chose the tree, the chat
  // of the next note doesn't take its place.
  const [treeFirst, setTreeFirst] = useState(false)
  const noteId = doc?.id ?? null
  if (chatClosedFor && chatClosedFor !== noteId) setChatClosedFor(null)
  // The chat that is open beside one note doesn't open beside the next one by itself.
  const elsewhere = prefs.side === 'Chat' && !chatBeside && !small
  const hasSide = !!doc || (chatStays && !small && prefs.side === 'Chat')
  // A note whose chat was moved to the right panel opens with it there immediately,
  // unless chat is minimized, AI is off, another panel is open, or it was closed here.
  const autoChat =
    !small &&
    !!doc &&
    chatBeside &&
    !chatStays &&
    prefs.ai.enabled &&
    !prefs.chatMinimized &&
    prefs.side === null &&
    chatClosedFor !== noteId &&
    !(narrow && prefs.left && treeFirst)
  const side = hasSide && !drawer && !elsewhere ? (autoChat ? 'Chat' : prefs.side) : null
  const outline = doc?.kind === 'note' && (sheet || (!small && prefs.outline)) && !drawer
  const showSide = (kind: RightPanel | null) => {
    const show = () => {
      setDrawer(false)
      // A small screen shows one panel at a time.
      if (small && kind) setSheet(false)
      if (kind) setTreeFirst(false)
      if (kind === 'Chat') setChatClosedFor(null)
      else if (kind === null && side === 'Chat') setChatClosedFor(noteId)
      update({ side: kind })
    }
    // A version can cover the note, which takes no focus before that is gone.
    if (side === 'History') flushSync(show)
    else show()
    if (!kind) refocus()
  }
  const showOutline = (value: boolean) => {
    setDrawer(false)
    setSheet(small && value)
    if (!small) update({ outline: value })
    else if (value) update({ side: null })
    if (!value) refocus()
  }
  return {
    tree: small ? drawer : prefs.left && !(narrow && side),
    showTree(value) {
      if (small) {
        setDrawer(value)
        if (!value) return
        update({ side: null })
        // Android takes the focus back to a caret, which it draws over the drawer.
        getSelection()?.removeAllRanges()
      } else if (value && narrow) {
        setTreeFirst(true)
        update({ left: true, side: null })
      } else {
        update({ left: value })
        // The title or the chat keeps the focus, but nothing in the tree can.
        const field = document.activeElement?.closest('input, textarea, [contenteditable]')
        if (!value && (!field || field.closest('.navigation'))) refocus()
      }
    },
    side,
    showSide,
    outline,
    showOutline,
    makeRoom() {
      setDrawer(false)
      if (small) update({ side: null })
    },
    closeSheet() {
      setSheet(false)
      update({ side: null })
    },
    closeTop() {
      if (drawer) {
        setDrawer(false)
        refocus()
      } else if (side) showSide(null)
      // Only on a small screen does it cover the note.
      else if (small && outline) showOutline(false)
      else return false
      return true
    },
  }
}
