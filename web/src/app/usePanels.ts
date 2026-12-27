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
  prefs,
  update,
  screen: { small, narrow },
  refocus,
}: {
  doc: Document | null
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
  const side = doc && !drawer ? prefs.side : null
  const outline = doc?.kind === 'note' && prefs.outline && !drawer
  const showSide = (kind: RightPanel | null) => {
    const show = () => {
      setDrawer(false)
      // A small screen shows one panel at a time.
      update(small && kind ? { side: kind, outline: false } : { side: kind })
    }
    // A version can cover the note, which takes no focus before that is gone.
    if (side === 'History') flushSync(show)
    else show()
    if (!kind) refocus()
  }
  const showOutline = (value: boolean) => {
    setDrawer(false)
    update(small && value ? { outline: true, side: null } : { outline: value })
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
      } else if (value && narrow) update({ left: true, side: null })
      else {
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
    closeSheet: () => update({ side: null, outline: false }),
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
