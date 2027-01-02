import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import { ExternalLink, FileText, Globe } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { Source } from '../../api'
import { whileResting } from '../../ui/rest'
import { useTouch } from '../../ui/typing'
import { citedBy, type Cited } from '../message/sources'

const checks = {
  found: undefined,
  missing: 'These words are not there. Check this source yourself.',
  unread: 'Folio could not read the page to check these words.',
  unsupported: 'The words are there, but they may not support this claim.',
}

function Card({ cited, from, pinned }: { cited: Cited; from: HTMLAnchorElement; pinned: boolean }) {
  const ref = useRef<HTMLElement>(null)
  const { quote, place, title, address, icon, check, opens } = cited
  useLayoutEffect(() => {
    const card = ref.current!
    // A label can go on in the next line. The card belongs to where it starts.
    const box = from.getClientRects()[0] ?? from.getBoundingClientRect()
    const below = box.bottom + 7
    const above = box.top - card.offsetHeight - 7
    const top = above >= 8 ? above : Math.min(below, innerHeight - card.offsetHeight - 8)
    card.style.top = `${Math.max(8, top)}px`
    card.style.left = `${Math.max(8, Math.min(box.left, innerWidth - card.offsetWidth - 8))}px`
  }, [from, cited])
  const note = check && checks[check]
  return (
    <aside
      ref={ref}
      className="note-hover source-card"
      data-pinned={pinned || undefined}
      role={pinned ? 'group' : 'tooltip'}
      aria-label={pinned ? 'Source' : undefined}
    >
      <small>
        {icon ? <img src={icon} alt="" /> : address ? <Globe size={14} /> : <FileText size={14} />}
        {place}
      </small>
      {title && <strong>{title}</strong>}
      <q>{quote}</q>
      {note && <em data-warn={check === 'unsupported' || undefined}>{note}</em>}
      {pinned && (
        <a href={address ?? from.href} {...(address && { target: '_blank', rel: 'noreferrer noopener' })}>
          <ExternalLink size={15} /> Open {opens}
        </a>
      )}
    </aside>
  )
}

/**
 * Shows what an answer cites while the mouse rests on a label or it has the focus. On a touch
 * screen, a tap does it, and the card has the link.
 */
export function useSourceCard(answer: RefObject<HTMLElement | null>, sources?: Source[]) {
  const [shown, setShown] = useState<{ cited: Cited; from: HTMLAnchorElement; pinned: boolean } | null>(null)
  const touch = useTouch()
  const show = (target: EventTarget, pinned: boolean) => {
    const from = target instanceof Element && target.closest<HTMLAnchorElement>('a.source-label')
    if (from) setShown({ cited: citedBy(from, sources), from, pinned })
    return !!from
  }
  const rest = useEffectEvent((target: Element, over: AbortSignal) => {
    if (show(target, false)) over.addEventListener('abort', () => setShown(null), { once: true })
  })
  useEffect(() => {
    const ends = new AbortController()
    whileResting(answer.current!, ({ target }, over) => rest(target, over), ends.signal)
    return () => ends.abort()
  }, [answer])
  const pinned = shown?.pinned
  useEffect(() => {
    if (!pinned) return
    const ends = new AbortController()
    const { signal } = ends
    const away = ({ target }: Event) => {
      if (!(target instanceof Element && target.closest('.source-card'))) setShown(null)
    }
    for (const type of ['pointerdown', 'scroll', 'keydown'])
      document.addEventListener(type, away, { capture: true, passive: true, signal })
    return () => ends.abort()
  }, [pinned])
  return {
    card: shown && createPortal(<Card key={shown.cited.quote} {...shown} />, document.body),
    events: {
      onClick(event: MouseEvent) {
        if (touch && show(event.target, true)) event.preventDefault()
      },
      onFocus({ target }: FocusEvent) {
        if (!touch && target.matches(':focus-visible')) show(target, false)
      },
      onBlur() {
        if (!shown?.pinned) setShown(null)
      },
    },
  }
}
