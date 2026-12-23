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
  { small, hasNote }: { small: boolean; hasNote: boolean },
) {
  const review = useExit(small || side === 'Chat' ? null : side)
  const chat = useExit((!small && side === 'Chat') || null)
  const contents = useExit((!small && outline) || null)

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
    contents,
    sheet: { open: !!wanted, kind, setHost: setSheetHost, onClosed: () => keep(null) },
    settled,
    // Where the assistant draws the chat and the comments.
    chatHost: small ? inSheet('Chat') : chat.element,
    commentsHost: small ? inSheet('Comments') : review.shown === 'Comments' ? review.element : null,
  }
}
