import { isStill, timing } from '../../ui/motion'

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
  if (isStill()) return change()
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

const SLIDE = 'make-room'
const stop = (element: Element) => {
  for (const animation of element.getAnimations()) if (animation.id === SLIDE) animation.cancel()
}
// The cards of a column or a day, and what is below them, by how far they are from its top.
const inAreas = (grid: HTMLElement) =>
  [...grid.children].flatMap((area) => {
    const { top } = area.getBoundingClientRect()
    return [...area.querySelectorAll<HTMLElement>('[data-glide], .view-new, .view-new-name, .view-more')].map(
      (item) => ({ item, top: item.getBoundingClientRect().top - top }),
    )
  })

/**
 * Lets a grid of columns or days make room for what is dragged over it, which can be one of the
 * columns. Call this before the place of that changes, and what it returns once the grid is
 * drawn anew.
 */
export function makeRoom(grid: HTMLElement) {
  const areas = [...grid.children] as HTMLElement[]
  const column = areas.find(({ dataset }) => 'dragging' in dataset)
  const lefts = new Map(column && areas.map((area) => [area, area.getBoundingClientRect().left]))
  const before = new Map(inAreas(grid).map(({ item, top }) => [item, top]))
  const { gridTemplateRows: rows } = getComputedStyle(grid)
  return (dragging: boolean) => {
    const items = [...before.keys()].filter((item) => item.isConnected)
    for (const element of [grid, ...areas, ...items]) stop(element)
    // While something is dragged, the grid only grows. What is under the pointer could leave it
    // otherwise, and come back at once, without an end.
    if (!dragging) grid.style.gridTemplateRows = ''
    const now = getComputedStyle(grid).gridTemplateRows
    if (dragging) grid.style.gridTemplateRows = now.replace(/[\d.]+px/g, 'minmax($&, auto)')
    if (isStill()) return
    if (now !== rows) grid.animate({ gridTemplateRows: [rows, now] }, { ...timing, id: SLIDE })
    for (const [area, old] of lefts) {
      const by = old - area.getBoundingClientRect().left
      if (Math.abs(by) < 1) continue
      // The others slide. What is dragged is with the pointer, and only shows where it would go.
      if (area !== column) area.animate({ translate: [`${by}px 0`, '0 0'] }, { ...timing, id: SLIDE })
      else if (dragging) area.animate({ opacity: 0, offset: 0 }, { ...timing, id: SLIDE })
    }
    for (const { item, top } of inAreas(grid)) {
      const old = before.get(item)
      if (old === undefined) {
        // What was let go is on its way there, and is not to be seen twice.
        if (dragging) item.animate({ opacity: 0, offset: 0 }, { ...timing, id: SLIDE })
      } else if (Math.abs(old - top) >= 1)
        item.animate({ translate: [`0 ${old - top}px`, '0 0'] }, { ...timing, id: SLIDE })
    }
  }
}
