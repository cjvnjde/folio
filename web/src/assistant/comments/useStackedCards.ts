import { useCallback, useLayoutEffect, type RefObject } from 'react'
import type { Thread } from '../../api'
import type { EditorHandle } from '../../editor/types'
import { stackCards } from './stackCards'

/**
 * Keeps the cards in the margin beside their passages while the note scrolls
 * and changes. The margin has one child for each thread. Does nothing without
 * an `active` thread or null, when the cards are in a panel.
 */
export function useStackedCards(
  host: RefObject<HTMLDivElement | null>,
  editor: RefObject<EditorHandle | null>,
  text: string,
  threads: Thread[],
  active: string | null | undefined,
) {
  const floating = active !== undefined
  const { length } = text
  const stack = useCallback(() => {
    if (!floating) return
    const margin = host.current!
    const { top, height } = margin.getBoundingClientRect()
    const cards = threads.map((thread, index) => {
      const shown = thread.status === 'open' && thread.from <= length
      const y = shown ? editor.current?.coordsAt(thread.from)?.top : undefined
      const element = margin.children[index] as HTMLElement
      // Without its passage a card stays where it is. It can get a new one in a moment.
      const old = thread.status === 'detached' ? parseFloat(element.style.top) : NaN
      const place = y === undefined ? old : y - top
      return { element, y: Number.isNaN(place) ? undefined : place, height: element.offsetHeight }
    })
    const selected = threads.findIndex((t) => t.id === active)
    for (const [index, place] of stackCards(cards, selected, height).entries()) {
      const { style } = cards[index].element
      style.visibility = place === null ? 'hidden' : ''
      if (place !== null) style.top = `${place}px`
    }
  }, [host, editor, threads, active, floating, length])
  useLayoutEffect(stack, [stack, text])
  useLayoutEffect(() => {
    if (!floating) return
    const margin = host.current!
    const observer = new ResizeObserver(stack)
    observer.observe(margin)
    for (const card of margin.children) observer.observe(card)
    const stop = editor.current?.watchLayout((motion) => {
      const cards = [...margin.children] as HTMLElement[]
      const { top } = margin.getBoundingClientRect()
      const before = cards.map((card) => (card.style.visibility ? null : card.getBoundingClientRect().top))
      stack()
      if (!motion) return
      // The cards keep pace with the text beside them.
      for (const [index, card] of cards.entries()) {
        if (card.style.visibility) continue
        const old = before[index]
        const from =
          old === null ? { opacity: 0 } : { transform: `translateY(${old - top - card.offsetTop}px)` }
        card.animate([from, {}], motion)
      }
    })
    return () => {
      stop?.()
      observer.disconnect()
    }
  }, [host, editor, floating, stack])
}
