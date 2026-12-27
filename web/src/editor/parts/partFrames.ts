import type { Frame } from '../../api'
import { partKey } from '../../markdown/passages'
import { boxIn, place } from './boxes'
import type { PartMark } from './partMarks'
import { pointerDrag } from './pointerDrag'
import './partMarks.css'

/** How a part shows: with a frame, as a line of its words, or only with its number. */
export type PartLook = 'frame' | 'words' | 'number'

/** What marks a part of the chat on the page. The first box of a part has its number at the corner. */
export function partBox(part: PartMark, look: PartLook, { lit = false, first = true } = {}) {
  const element = document.createElement('span')
  element.className = `part-box is-${look}`
  element.classList.toggle('is-sent', !!part.sent)
  element.classList.toggle('is-lit', lit)
  element.dataset.part = partKey(part)
  if (first) {
    const number = document.createElement('span')
    number.className = 'part-number'
    number.textContent = String(part.id)
    element.append(number)
  }
  return element
}

/** The same for each of its places on a page or a picture. */
export const partBoxes = (part: PartMark, boxes: Frame[], lit?: string) =>
  boxes.map((box, index) => {
    const element = partBox(part, part.image ? 'frame' : 'words', {
      lit: lit === partKey(part),
      first: !index,
    })
    place(element, box)
    return element
  })

// Smaller ones come from a click.
const smallest = 8

/** Draws a frame on a page or a picture with the pointer that went down there. */
export function dragFrame(area: HTMLElement, start: PointerEvent, signal?: AbortSignal) {
  return new Promise<Frame | undefined>((done) => {
    const bounds = area.getBoundingClientRect()
    const within = (value: number, from: number, to: number) => Math.min(to, Math.max(from, value))
    const x = within(start.clientX, bounds.left, bounds.right)
    const y = within(start.clientY, bounds.top, bounds.bottom)
    const element = document.createElement('span')
    element.className = 'part-box is-frame is-pending'
    let frame: Frame | undefined
    const finish = (frame?: Frame) => {
      element.remove()
      done(frame)
    }
    signal?.addEventListener('abort', () => finish(), { once: true })
    pointerDrag(area, start, {
      move(dx, dy) {
        const toX = within(x + dx, bounds.left, bounds.right)
        const toY = within(y + dy, bounds.top, bounds.bottom)
        const [left, right] = [Math.min(x, toX), Math.max(x, toX)]
        const [top, bottom] = [Math.min(y, toY), Math.max(y, toY)]
        const large = right - left >= smallest && bottom - top >= smallest
        const box = boxIn(bounds, { left, top, right, bottom })
        frame = large ? box : undefined
        place(element, box)
        if (!element.isConnected) area.append(element)
      },
      end: (complete) => finish(complete ? frame : undefined),
    })
  })
}
