const timing = { duration: 160, easing: 'cubic-bezier(.2,.75,.25,1)' }

// Where things are in the box, so that only what moves in it slides.
function places(box: HTMLElement) {
  const { left, top } = box.getBoundingClientRect()
  return new Map(
    [...box.querySelectorAll<HTMLElement>('[data-glide]')].map((item) => {
      const rect = item.getBoundingClientRect()
      return [item.dataset.glide!, { left: rect.left - left, top: rect.top - top, item, rect }]
    }),
  )
}

/**
 * Lets what has `data-glide` in a box slide to its new place when `change` draws it anew.
 * New items fade in. One that was dragged comes from where it was dropped.
 */
export function glide(box: HTMLElement, change: () => void, dropped?: { id: string; rect: DOMRect }) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return change()
  const before = new Map<string, { left: number; top: number }>(places(box))
  if (dropped) {
    const { left, top } = box.getBoundingClientRect()
    before.set(dropped.id, { left: dropped.rect.left - left, top: dropped.rect.top - top })
  }
  change()
  if (!before.size) return
  for (const [id, { left, top, item, rect }] of places(box)) {
    if (rect.bottom < 0 || rect.top > innerHeight) continue
    const old = before.get(id)
    if (!old) item.animate({ opacity: [0, 1] }, timing)
    else if (Math.abs(old.left - left) >= 1 || Math.abs(old.top - top) >= 1) {
      // What goes to another column is above what only makes room for it.
      const zIndex = Math.abs(old.left - left) >= 1 ? 1 : 0
      const translate = [`${old.left - left}px ${old.top - top}px`, '0 0']
      item.animate({ translate, zIndex: [zIndex, zIndex] }, timing)
    }
  }
}
