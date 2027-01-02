/**
 * Holds the extra bottom padding that a floating chat added while the page is scrolled into it.
 * When the chat closes, the page stays where it is; scrolling up or adding content below gives
 * the space back pixel for pixel.
 */
export function holdBottomSpace(scroller: HTMLElement, content: HTMLElement, onChange?: () => void) {
  let held = 0
  let lastPadding = -1
  let frame = 0

  function set(next: number, paddingChanged: boolean) {
    const changed = next !== held
    if (changed) {
      held = next
      if (next > 0) content.style.setProperty('--bottom-hold', `${next}px`)
      else content.style.removeProperty('--bottom-hold')
    }
    if (changed || paddingChanged) onChange?.()
  }

  function update() {
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    if (scroller.clientHeight <= 0) return
    const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    const top = Math.max(0, Math.min(scroller.scrollTop, maxScroll))
    if (top <= 0) {
      lastPadding = -1
      return set(0, false)
    }
    const height = content.getBoundingClientRect().height
    if (height <= 0) return
    const paddingBottom = parseFloat(getComputedStyle(content).paddingBottom) || 0
    const paddingChanged = lastPadding >= 0 && paddingBottom !== lastPadding
    lastPadding = paddingBottom
    const contentEnd = height - paddingBottom
    const needed = Math.max(0, Math.ceil(top + scroller.clientHeight - contentEnd))
    set(Math.min(needed, Math.ceil(paddingBottom)), paddingChanged)
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update)
  }

  const observer = new ResizeObserver(schedule)
  scroller.addEventListener('scroll', update, { passive: true })
  observer.observe(content)
  observer.observe(scroller)
  update()
  return () => {
    if (frame) cancelAnimationFrame(frame)
    scroller.removeEventListener('scroll', update)
    observer.disconnect()
    if (held > 0) content.style.removeProperty('--bottom-hold')
  }
}
