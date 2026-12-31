import { useEffect, useState } from 'react'
import { useExit } from '../ui/useExit'
import type { PagePanel } from './panels'
import type { Panels } from './usePanels'

/**
 * What is on the screen of the open panels. Each one stays until it has slid
 * away. Beside the page they are apart; a small screen has one sheet for all.
 */
export function useShownPanels(
  { side, outline }: Pick<Panels, 'side' | 'outline'>,
  { small, hasNote, noteKey = '' }: { small: boolean; hasNote: boolean; noteKey?: string },
) {
  const review = useExit(small || side === 'Chat' ? null : side)
  const chatOpen = (!small && side === 'Chat') || null
  const chat = useExit(chatOpen)
  const contents = useExit((!small && outline) || null)

  // Opening a note with its chat docked beside it (or switching between notes) shows the
  // panel immediately without a slide animation; interactions on the same note still animate.
  const [chatState, setChatState] = useState({ noteKey, open: !!chatOpen, still: true })
  let chatStill = chatState.still
  if (chatState.noteKey !== noteKey) {
    chatStill = true
    setChatState({ noteKey, open: !!chatOpen, still: true })
  } else if (chatState.open !== !!chatOpen) {
    chatStill = false
    setChatState({ noteKey, open: !!chatOpen, still: false })
  }
  useEffect(() => {
    if (!chatStill) return
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() =>
        setChatState((state) => (state.still ? { ...state, still: false } : state)),
      )
    })
    return () => {
      cancelAnimationFrame(outer)
      cancelAnimationFrame(inner)
    }
  }, [chatStill, noteKey])

  const wanted: PagePanel | null = small ? (side ?? (outline ? 'Contents' : null)) : null
  const [last, keep] = useState(wanted)
  if (wanted && wanted !== last) keep(wanted)
  const kind = small ? (wanted ?? last) : null
  const [sheetHost, setSheetHost] = useState<HTMLElement | null>(null)

  // A panel that comes with the first note is just there. Later ones slide in.
  const [settled, settle] = useState(false)
  useEffect(() => settle(hasNote), [hasNote])

  const inSheet = (panel: PagePanel) => (kind === panel ? sheetHost : null)
  return {
    review,
    chat,
    chatStill,
    contents,
    sheet: { open: !!wanted, kind, setHost: setSheetHost, onClosed: () => keep(null) },
    settled,
    // Where the assistant draws the chat and the comments.
    chatHost: small ? inSheet('Chat') : chat.element,
    commentsHost: small ? inSheet('Comments') : review.shown === 'Comments' ? review.element : null,
  }
}
