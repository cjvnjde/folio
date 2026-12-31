import { isPicture } from '../media/gallery'
import { pointerDrag } from '../parts/pointerDrag'
import { maximum, sameSize, type Size } from '../parts/resize'
import { beginHold, goOn, stopsNear, type Hold } from './stops'
import './resizable.css'

// A hand that goes along one direction drifts into the other one. Up to this share of the way,
// going back there does nothing.
const DRIFT = 1 / 3
const steady = (way: number, other: number) =>
  Math.sign(way) * Math.max(0, Math.abs(way) - Math.abs(other) * DRIFT)
// Where each direction has a side of its own, it does nothing until it is more than that. Then it
// catches up with the hand.
const meant = (way: number, other: number) =>
  Math.sign(way) * Math.min(Math.abs(way), 2 * Math.abs(steady(way, other)))

/**
 * How much larger a box gets that keeps its shape. The corner follows the direction that makes
 * more of a difference. When one direction makes the box larger and the other one smaller, both
 * count, so that the size never jumps from what the one asks for to what the other does.
 */
function growth({ width, height }: Size, x: number, y: number, max = Infinity) {
  const apart = x * y < 0
  const across = Math.min(max, (apart ? steady(x, y) : x) / width)
  const down = Math.min(max, (apart ? steady(y, x) : y) / height)
  return Math.max(0, across, down) + Math.min(0, across, down)
}

/** The size of a box after a drag of one of its edges or corners. */
export function dragSize(
  start: Size,
  edge: string,
  dx: number,
  dy: number,
  proportional: boolean,
  max = Infinity,
) {
  const x = edge.includes('w') ? -dx : edge.includes('e') ? dx : 0
  const y = edge.includes('n') ? -dy : edge.includes('s') ? dy : 0
  if (proportional) {
    const factor = Math.min(
      maximum / start.width,
      maximum / start.height,
      Math.max(48 / start.width, 32 / start.height, 1 + growth(start, x, y, max)),
    )
    return { width: Math.round(start.width * factor), height: Math.round(start.height * factor) }
  }
  return {
    width: Math.min(maximum, Math.max(x ? 48 : 1, Math.round(start.width + x))),
    height: Math.min(maximum, Math.max(y ? 32 : 1, Math.round(start.height + y))),
  }
}

/** How wide the text around a block is, and how wide the page lets the block be. */
interface Room {
  text: number
  page: number
}

/**
 * How much wider a block gets when one of its sides goes this far out. Once it is wider than the
 * text, it is in the middle of the page and grows to both sides.
 */
export function widening(width: number, out: number, { text, page }: Room) {
  // Where the side is, seen from the other end of the text.
  const side = Math.min(width, (width + text) / 2) + out
  return Math.min(page, Math.max(side, 2 * side - text)) - width
}

// How close the mouse gets to an edge before the handle there shows.
const REACH = 32

/** The edge or corner that a point in a box is close to. Empty in the middle. */
export function edgeNear({ left, top, width, height }: Omit<DOMRect, 'toJSON'>, x: number, y: number) {
  const side = (at: number, length: number, start: string, end: string) => {
    // A low block has a middle as well.
    const reach = Math.min(REACH, length / 4)
    return at < reach ? start : at > length - reach ? end : ''
  }
  return side(y - top, height, 'n', 's') + side(x - left, width, 'w', 'e')
}

/**
 * How high a row of pictures can get. `most` is for each picture the height at which it is as
 * wide as the page. The row stops with the first one, or they would no longer be equally high.
 */
export function rowLimit(most: number[], height: number) {
  // A very wide picture can be there from the start. The others don't wait for it.
  return Math.min(maximum, ...most.filter((one) => one > height - 1))
}

/** Whether the width of a block says how high it is: a picture or a diagram. */
export const hasShape = ({ kind, source, target = '' }: { kind: string; source: string; target?: string }) =>
  kind === 'mermaid' ||
  (kind === 'embed' && isPicture(target)) ||
  (kind === 'html' && /^\s*<img\b[^>]*>\s*$/i.test(source))

/** What gives such a block its shape, once it is drawn. */
export const shapeOf = (frame: HTMLElement) =>
  frame.querySelector('.fr-picture > :is(img, video), .fr-media > video, .fr-diagram')

/** The chosen height of a block. With a shape of its own it is as high as its width makes it. */
export const heightOf = (size: Size | undefined, shaped: boolean) =>
  shaped && size?.width ? 0 : (size?.height ?? 0)

/** Whether a block that is drawn has a size to choose. Its styles leave out the handles if not. */
export function resizes(host: HTMLElement) {
  const handles = host.querySelector('.fr-handles')
  return !!handles && getComputedStyle(handles).display !== 'none'
}

// The top right corner has the tools of the block.
const edges = {
  nw: 'top left',
  n: 'top',
  e: 'right',
  se: 'bottom right',
  s: 'bottom',
  sw: 'bottom left',
  w: 'left',
}

/** How a kind of block takes another size. */
interface Way {
  /** The handles that it has. */
  edges: string[]
  /** Shows the block in a size, or in its own. */
  apply: (size?: Size) => void
  /**
   * Measures the block at the start of a drag. The result shows the size after one this far. With
   * the time of each step, it can hold on the way.
   */
  start: (time?: number) => (edge: string, dx: number, dy: number, time?: number) => Size | undefined
}

/** Lines at the stops that a drag comes close to. They are there until the next drag, and fade with this one. */
function stopLines(handles: HTMLElement, stops: number[]) {
  const lines = new Map(
    stops.map((stop) => {
      const line = document.createElement('span')
      line.className = 'fr-stop'
      line.style.left = `${stop}px`
      return [stop, line]
    }),
  )
  handles.querySelectorAll('.fr-stop').forEach((line) => line.remove())
  handles.append(...lines.values())
  return (hold: Hold) => {
    const near = stopsNear(hold, stops)
    for (const [stop, line] of lines) {
      line.style.setProperty('--near', `${near.get(stop) ?? 0}`)
      line.classList.toggle('is-held', stop === hold.stop)
    }
  }
}

/** Follows a drag with the width of a block, which holds at the stops on the way. */
function holding(handles: HTMLElement, width: number, begun = 0, stops?: number[]) {
  let hold = beginHold(width, begun)
  let show: ReturnType<typeof stopLines> | undefined
  return (asked: number, time?: number) => {
    if (!stops || time === undefined) return asked
    hold = goOn(hold, asked, time, stops)
    show ??= stopLines(handles, stops)
    show(hold)
    return hold.size
  }
}

// A block in a line or in a list stays where it begins.
const beside: Room = { text: Infinity, page: Infinity }

function roomFor(frame: HTMLElement): Room {
  if (!frame.closest('.folio-rendered:not(.folio-list-media)')) return beside
  const style = getComputedStyle(frame)
  const [text, page, inset] = ['--ed-text', '--ed-full', '--inset'].map(
    (name) => parseFloat(style.getPropertyValue(name)) || 0,
  )
  return text ? { text: text - 2 * inset, page } : beside
}

function showSize(frame: HTMLElement, width: string, height: number) {
  frame.classList.toggle('fr-sized', !!width || !!height)
  frame.classList.toggle('fr-auto-height', !!width && !height)
  frame.style.width = width
  frame.style.setProperty('--frame-width', width)
  frame.style.height = height ? `${height}px` : ''
}
const widthOf = (size?: Size) => (size?.fullWidth ? 'var(--ed-full)' : size?.width ? `${size.width}px` : '')

/** Shows a picture that isn't drawn yet, and has this shape, in the size that was chosen for it. */
export const showPictureSize = (frame: HTMLElement, size: Size, ratio: number) =>
  showSize(frame, widthOf(size) || `${Math.round(size.height * ratio)}px`, 0)

function whole(
  frame: HTMLElement,
  handles: HTMLElement,
  { kind, shaped = false, stops }: Pick<Options, 'kind' | 'shaped' | 'stops'>,
): Way {
  frame.append(handles)
  function apply(size?: Size) {
    const height = heightOf(size, shaped)
    let width = size?.width
    if (shaped && height) {
      // Only a height was asked for. The width follows from that once the picture is there.
      showSize(frame, '', 0)
      const box = shapeOf(frame)?.getBoundingClientRect()
      if (box?.height) width = Math.min(maximum, Math.round((height * box.width) / box.height))
    }
    showSize(frame, widthOf(size && { ...size, width: width ?? 0 }), shaped && width ? 0 : height)
  }
  return {
    edges: Object.keys(edges),
    apply,
    start(begun) {
      const box = ((shaped && shapeOf(frame)) || frame).getBoundingClientRect()
      const held = holding(handles, box.width, begun, stops?.())
      // On a page of its own, a picture is always in the middle.
      const room = kind === 'asset' ? { text: 0, page: Infinity } : roomFor(frame)
      const limit = Number.isFinite(room.page)
        ? Math.min(maximum, Math.max(Math.round(box.width), Math.round(room.page)))
        : maximum
      return (edge, dx, dy, time) => {
        const out = edge.includes('w') ? -1 : 1
        const maxGrow = shaped && box.width > 0 ? limit / box.width - 1 : Infinity
        const size = dragSize(box, edge, out * widening(box.width, out * dx, room), dy, shaped, maxGrow)
        size.width = Math.min(limit, held(Math.min(limit, size.width), time))
        if (shaped) size.height = 0
        apply(size)
        return size
      }
    },
  }
}

// How high the pictures of a row or the columns of a board are, which can scroll.
const setHeight = (frame: HTMLElement, height?: number) =>
  frame.style.setProperty('--chosen-height', height ? `${height}px` : '')

/** How high a row or a board is now, and the size that makes it as high as asked, if it can be. */
interface Heights {
  shown: number
  sized: (height: number) => Size
}

const heightBetween = (least: number, height: number, most: number): Size => ({
  width: 0,
  height: Math.round(Math.min(most, Math.max(least, height))),
})

/** The height of the pictures of a row, or nothing until one is there. */
export function rowHeights(frame: HTMLElement): Heights | undefined {
  const pictures = [...frame.querySelectorAll('.fr-strip .fr-picture > :is(img, video)')]
  const heights = () => pictures.map((one) => one.getBoundingClientRect().height)
  const shown = Math.max(0, ...heights())
  if (!shown) return
  const strip = frame.querySelector('.fr-strip')!
  const allowed = parseFloat(getComputedStyle(strip).getPropertyValue('--row-height')) || shown
  const chosen = frame.style.getPropertyValue('--chosen-height')
  setHeight(frame, maximum)
  const most = heights()
  frame.style.setProperty('--chosen-height', chosen)
  const height = Math.min(allowed, Math.max(...most))
  const limit = rowLimit(most, height)
  return {
    shown,
    // Small pictures are lower than the row lets them be.
    sized: (next) => heightBetween(48, next > shown ? height + next - shown : next, limit),
  }
}

/** The height of a board, or nothing until it is there. It ends below the last card. */
export function boardHeights(frame: HTMLElement): Heights | undefined {
  const board = frame.querySelector<HTMLElement>('.view-board')
  if (!board?.offsetHeight) return
  const { offsetHeight: shown, clientHeight, scrollHeight } = board
  return { shown, sized: (next) => heightBetween(96, next, scrollHeight + shown - clientHeight) }
}

// All pictures of a row have one height.
function row(frame: HTMLElement, handles: HTMLElement): Way {
  const strip = () => frame.querySelector('.fr-strip')
  const scrolled = (row = strip()) => (row?.scrollLeft ? row.scrollLeft / row.scrollWidth : 0)
  // The row stays scrolled to the same place.
  function apply(size?: Size, place = scrolled()) {
    setHeight(frame, size?.height)
    const row = place && strip()
    if (row) row.scrollTo({ left: place * row.scrollWidth, behavior: 'instant' })
  }
  return {
    edges: Object.keys(edges),
    apply,
    start() {
      const row = strip()!
      const { shown, sized } = rowHeights(frame)!
      const picture = handles.parentElement!.querySelector(':scope > :is(img, video)') ?? handles
      const box = picture.getBoundingClientRect()
      // The row grows from its left end, so what is further to the right moves more.
      const left = row.getBoundingClientRect().left + parseFloat(getComputedStyle(row).paddingLeft)
      const start = { width: Math.max(box.width, box.right - left), height: box.height }
      const place = scrolled()
      return (edge, dx, dy) => {
        const size = sized(shown + dragSize(start, edge, dx, dy, true).height - start.height)
        apply(size, place)
        return size
      }
    },
  }
}

/** A narrower view has no room for the month of a calendar and the buttons beside it. */
export const narrowestView = 300

// A dynamic view is as high as what it lists. Only a board has a height to choose as well.
function listing(frame: HTMLElement, handles: HTMLElement, { stops }: Pick<Options, 'stops'>): Way {
  let shown: Size | undefined
  frame.append(handles)
  function apply(size?: Size) {
    shown = size
    showSize(frame, widthOf(size), 0)
    setHeight(frame, size?.height)
  }
  return {
    // The other corners have its own buttons, and how many notes there are.
    edges: ['e', 'se', 's', 'w'],
    apply,
    start(begun) {
      const before = shown
      const { width } = frame.getBoundingClientRect()
      const held = holding(handles, width, begun, stops?.())
      const room = roomFor(frame)
      const board = boardHeights(frame)
      return (edge, dx, dy, time) => {
        const both = board && edge === 'se'
        const out = edge === 's' ? 0 : edge === 'w' ? -dx : both ? meant(dx, dy) : dx
        const down = both ? meant(dy, dx) : edge === 's' ? dy : 0
        let size = before
        // A side that is not dragged stays as it was chosen, or free.
        if (out) {
          const wide = Math.max(narrowestView, Math.round(width + widening(width, out, room)))
          size = { width: held(Math.min(maximum, wide), time), height: before?.height ?? 0 }
        }
        if (board && down) size = { width: 0, ...size, height: board.sized(board.shown + down).height }
        apply(size)
        return size
      }
    },
  }
}

// A line around the corner. The wider one below it sets it off from what is behind it.
const line = '<path d="M18.5 8v4.5a6 6 0 0 1-6 6H8"/>'
const corner = `<svg viewBox="0 0 24 24" aria-hidden="true">${line}${line}</svg>`

// A picture or the first image of a video is there.
function whenDrawn(frame: HTMLElement, done: (event: Event) => void) {
  for (const type of ['load', 'loadedmetadata']) frame.addEventListener(type, done, true)
}

interface Options {
  kind: string
  /** See `hasShape`. */
  shaped?: boolean
  size?: Size
  /** The widths where a drag holds for a moment. */
  stops?: () => number[]
  /** Keeps a size, or nothing for its own one. `held` tells that a key was not let go since the last one. */
  save: (size?: Size, held?: boolean) => void
}

/** Lets a block be dragged to another size. Gives a way to show one that comes from elsewhere. */
export function resizable(frame: HTMLElement, options: Options) {
  const { kind, shaped, size: initial, save } = options
  const handles = document.createElement('span')
  handles.className = 'fr-handles'
  // A row has one set of them, at the picture under the mouse. The page of a file has its
  // name in the frame as well.
  if (kind === 'gallery' || kind === 'asset') {
    const move = ({ target, type }: Event) => {
      const picture = (target as Element).closest('.fr-picture')
      if (!picture || picture === handles.parentElement) return
      // Until the mouse is there, the first one that is loaded has them for the keyboard.
      if (type === 'pointerover' || !handles.closest('.fr-picture')) picture.append(handles)
    }
    frame.addEventListener('pointerover', move)
    whenDrawn(frame, move)
  }
  const way =
    kind === 'gallery'
      ? row(frame, handles)
      : kind === 'view'
        ? listing(frame, handles, options)
        : whole(frame, handles, options)
  const { apply, start } = way
  let saved = initial
  if (initial) apply(initial)
  if (shaped) whenDrawn(frame, () => saved?.height && apply(saved))
  function commit(size?: Size, held = false) {
    apply(size)
    saved = size
    save(size, held)
  }
  const grips = new Map<string, HTMLElement>()
  for (const [edge, label] of Object.entries(edges)) {
    if (!way.edges.includes(edge)) continue
    const handle = document.createElement('button')
    handle.type = 'button'
    handle.className = `fr-grip fr-${edge.length === 2 ? 'corner' : 'side'} fr-${edge}`
    handle.tabIndex = edge === 'se' ? 0 : -1
    handle.title = `Resize from ${label} · Double-click to reset`
    handle.setAttribute('aria-label', `Resize preview from ${label}. Arrow keys resize; Enter resets.`)
    handle.value = edge
    if (edge.length === 2) handle.innerHTML = corner
    grips.set(edge, handle)
    handles.append(handle)
  }
  // The mark at the bottom right says that the block can be resized. The other handles
  // show once the mouse is close to them.
  let near: HTMLElement | undefined
  function approach(edge = '') {
    const next = grips.get(edge) ?? grips.get(edge.charAt(0))
    if (next === near) return
    near?.classList.remove('is-near')
    near = next
    near?.classList.add('is-near')
  }
  const follow = ({ target, pointerType, buttons, clientX, clientY }: PointerEvent) => {
    if (pointerType === 'touch' || buttons) return
    const box = handles.parentElement
    const over = target as Element
    // A page in the block keeps the mouse to itself, so it is not known where that goes.
    if (!box?.contains(over) || over.closest('iframe, .fr-block-tools')) approach()
    else approach(edgeNear(box.getBoundingClientRect(), clientX, clientY))
  }
  frame.addEventListener('pointerover', follow)
  frame.addEventListener('pointermove', follow)
  frame.addEventListener('pointerleave', () => approach())
  handles.onkeydown = (event) => {
    if (!event.key.startsWith('Arrow')) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.shiftKey ? 32 : 8
    const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0
    commit(start()('se', dx, dy), event.repeat)
  }
  handles.onclick = (event) => {
    if (event.detail === 0 || event.detail === 2) commit()
  }
  handles.onpointerdown = (event) => {
    const handle = (event.target as Element).closest('button')
    if (!handle || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    const drag = start(event.timeStamp)
    let size: Size | undefined
    frame.classList.add('fr-resizing')
    pointerDrag(handle, event, {
      move(dx, dy, { timeStamp }) {
        if (size || Math.abs(dx) + Math.abs(dy) >= 3) size = drag(handle.value, dx, dy, timeStamp)
      },
      end(complete) {
        frame.classList.remove('fr-resizing')
        if (!complete) apply(saved)
        else if (size) commit(size)
      },
    })
  }
  return (size?: Size) => {
    if (sameSize(size, saved)) return
    saved = size
    apply(size)
  }
}
