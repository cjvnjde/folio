/**
 * A swipe scrolls what is in the sheet, and only one that starts at its end goes on to fill the
 * screen. The drawer itself takes those that find nothing to scroll, such as on the header, and
 * those that pull it down from the start.
 */
export function growAtEnd(popup: HTMLElement, grow: () => void) {
  let from: { x: number; y: number } | undefined
  const start = ({ target, touches }: TouchEvent) => {
    from = undefined
    if (popup.hasAttribute('data-expanded') || touches.length > 1) return
    const scrollers: HTMLElement[] = []
    for (let el = target as HTMLElement | null; el && el !== popup; el = el.parentElement)
      if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))
        scrollers.push(el)
    const atEnd = scrollers.every((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2)
    if (scrollers.length && atEnd) from = { x: touches[0].clientX, y: touches[0].clientY }
  }
  const move = ({ touches }: TouchEvent) => {
    if (!from) return
    const up = from.y - touches[0].clientY
    const aside = Math.abs(touches[0].clientX - from.x)
    if (Math.max(Math.abs(up), aside) < 10) return
    from = undefined
    if (up > aside) grow()
  }
  popup.addEventListener('touchstart', start, { capture: true, passive: true })
  popup.addEventListener('touchmove', move, { passive: true })
  return () => {
    popup.removeEventListener('touchstart', start, true)
    popup.removeEventListener('touchmove', move)
  }
}
