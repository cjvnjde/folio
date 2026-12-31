import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type DOMAttributes,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import type { ChatInfo, Document, Passage } from '../../api'
import { chatAt } from '../../chats/links'
import { lightOnPage, partMarks } from '../../editor/parts/partMarks'
import { isPartInView } from '../../editor/parts/partPlaces'
import { partKey } from '../../markdown/passages'
import { excerpt } from '../../markdown/plain'
import type { Vault } from '../../sync/types'
import { whileOver, whileResting } from '../../ui/rest'
import { ChatCard } from './ChatCard'
import { PartCard } from './PartCard'
import { partAt } from './parts'

interface Preview {
  text: string
  /** Shows this part, and not a text. */
  part?: Passage
  /** Shows this chat. */
  chat?: Pick<ChatInfo, 'id' | 'documentId' | 'title'>
  left: number
  top: number
  above: boolean
  /** How tall it can be there. */
  room: number
  /** A file chip in the prompt was clicked. It stays until the focus leaves the chip. */
  pinned: boolean
}

/**
 * Shows what a file, a part or another chat in the chat refers to while the mouse rests on it or it is
 * focused. Other elements than those of a part carry the text to show in `data-preview`.
 * `chat` is where the chat belongs, and `open` the note that is open.
 */
export function useReferencePreview(
  root: RefObject<HTMLElement | null>,
  vault: Vault,
  chat: string,
  open?: Document,
) {
  const { entries, read } = vault
  const [preview, setPreview] = useState<Preview | null>(null)
  const card = useRef<HTMLDivElement>(null)
  // While a long preview is kept for the mouse, which can be on it.
  const kept = useRef<AbortController>(undefined)
  const hide = () => {
    kept.current?.abort()
    setPreview(null)
  }
  const words = () => card.current?.querySelector('.ai-part-words')
  useLayoutEffect(() => {
    const long = words()
    card.current?.toggleAttribute('data-scrolls', !!long && long.scrollHeight > long.clientHeight)
  }, [preview])
  useEffect(() => () => kept.current?.abort(), [])

  function show(target: EventTarget) {
    const token =
      target instanceof Element &&
      target.closest<HTMLElement>(
        '[data-part], .ai-mention, .ai-server, a[href^="/chat/"], a[href*="#chat-"], :is(.ai-markdown, .ai-did) a[data-preview]:not(.source-label)',
      )
    const part = partAt(target)
    const chat = chatAt(token ? token.getAttribute('href') : undefined)
    if (!token || !(part || chat || token.dataset.preview)) return
    // A press on it opens the chat.
    if (chat && token.matches(':focus:not(:focus-visible)')) return
    const pinned = token.matches('button.ai-mention:focus')
    if (preview?.pinned && !pinned) return
    // The place on the page is lit, so nobody needs its words a second time.
    if (part && token.matches('.ai-part') && isPartInView(partKey(part), root.current!)) return
    // A label shows it where the preview of its message does.
    const own =
      part &&
      token.closest('.ai-prompt, .ai-user')?.querySelector(`.ai-attached > [data-part='${partKey(part)}']`)
    const box = (own ?? token).getBoundingClientRect()
    const row = own?.parentElement!.getBoundingClientRect() ?? box
    const middle = Math.max(row.left, Math.min(row.right, box.left + box.width / 2))
    const above = pinned ? box.top > innerHeight - box.bottom : box.top > 180
    const margin = Math.min(165, innerWidth * 0.45) + 6
    const next: Preview = {
      text: token.dataset.preview ?? '',
      part,
      chat: chat && { ...chat, title: token.textContent.replace(/^@/, '') },
      pinned,
      left: Math.max(margin, Math.min(innerWidth - margin, middle)),
      top: above ? box.top - 7 : box.bottom + 7,
      above,
      room: (above ? box.top : innerHeight - box.bottom) - 15,
    }
    kept.current?.abort()
    setPreview(next)
    if (part || chat) return
    const note = entries.find((e) => !e.deleted && e.kind === 'note' && e.path === next.text)
    if (!note) return
    void read(note.id).then(
      ({ text }) =>
        setPreview((current) =>
          current === next ? { ...next, text: next.text + '\n' + excerpt(text) } : current,
        ),
      // The path alone is still a useful preview.
      () => {},
    )
  }

  const rest = useEffectEvent((target: Element, shown: AbortSignal) => {
    show(target)
    const leave = () => setPreview((current) => (current?.pinned ? current : null))
    shown.addEventListener('abort', () => keep(target, shown.reason) || leave(), { once: true })
  })
  /** Leaves a preview that goes on below where it is, for the mouse to scroll it. */
  const keep = useEffectEvent((target: Element, moved: unknown) => {
    const part = preview?.part
    const owner = target.closest('[data-part]')
    if (!part || !owner || !card.current?.hasAttribute('data-scrolls')) return false
    if (!(moved instanceof Event && /^pointer(?:move|leave)$/.test(moved.type))) return false
    const ends = (kept.current = new AbortController())
    const leave = () => {
      hide()
      // The mouse can be on another part by now.
      if (partMarks().onPage === partKey(part)) lightOnPage()
    }
    whileOver({ preview: card.current, owner, moved }, leave, ends.signal)
    return true
  })
  useEffect(() => {
    const ends = new AbortController()
    whileResting(root.current!, ({ target }, shown) => rest(target, shown), ends.signal)
    return () => ends.abort()
  }, [root])
  const events: DOMAttributes<HTMLElement> = {
    onFocusCapture: (event) => show(event.target),
    onBlurCapture: hide,
    onScrollCapture(event) {
      if (event.currentTarget.contains(event.target as Node)) hide()
    },
  }
  const shown =
    preview &&
    createPortal(
      <div
        ref={card}
        className="ai-reference-preview"
        data-pinned={preview.pinned || undefined}
        onMouseDown={(event) => event.preventDefault()}
        role="tooltip"
        style={{
          left: preview.left,
          top: preview.top,
          maxHeight: preview.part && preview.room,
          transform: preview.above ? 'translate(-50%,-100%)' : 'translateX(-50%)',
        }}
      >
        {preview.part ? (
          <PartCard part={preview.part} {...{ vault, chat, open }} />
        ) : preview.chat ? (
          <ChatCard {...preview.chat} />
        ) : (
          preview.text
        )}
      </div>,
      document.body,
    )
  /** Whether the mouse can be on its way to a preview, which leaves the place on the page lit. */
  const isKept = () => !!kept.current && !kept.current.signal.aborted
  return { card: shown, events, show, hide, isKept }
}
