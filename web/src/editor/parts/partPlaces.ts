// Where a line or a frame is looked at: in the middle, or else near its corners.
const spots = [0.5, 0.1, 0.9]

/** What an element scrolls in or is cut off by. */
function viewOf(element: Element) {
  let view = element.parentElement
  while (view && getComputedStyle(view).overflow === 'visible') view = view.parentElement
  return view ?? document.documentElement
}

function isInView(mark: Element) {
  const view = viewOf(mark)
  const { left, top, right, bottom } = view.getBoundingClientRect()
  // One that is only a number has no size of its own.
  const boxes = [mark, ...mark.children].flatMap((element) => [...element.getClientRects()])
  return boxes.some((box) => {
    const from = { x: Math.max(box.left, left, 0), y: Math.max(box.top, top, 0) }
    const to = { x: Math.min(box.right, right, innerWidth), y: Math.min(box.bottom, bottom, innerHeight) }
    if (from.x >= to.x || from.y >= to.y) return false
    // A file or the chat can be over it.
    return spots.some((part) =>
      view.contains(
        document.elementFromPoint(from.x + (to.x - from.x) * part, from.y + (to.y - from.y) * part),
      ),
    )
  })
}

/** Whether someone sees a place of this part on the page. `chat` only names it. */
export const isPartInView = (key: string, chat: Element) =>
  [...document.querySelectorAll(`[data-part='${key}']`)].some(
    (mark) => !chat.contains(mark) && isInView(mark),
  )
