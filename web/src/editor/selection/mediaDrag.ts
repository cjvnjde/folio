import { EditorView, type ViewUpdate } from '@codemirror/view'
import { isStill, timing } from '../../ui/motion'
import { picturePath } from '../../vault/fileTypes'
import { isPicture } from '../media/gallery'
import type { BlockElement } from '../render/blockElement'
import { primeEmbed } from '../render/compile'
import { moveSizes, sizesFor } from '../render/layout'
import { showPictureSize } from '../render/resizable'
import { formatting } from '../text/presentation'
import type { Span } from '../text/textChanges'
import { carry, edgeScroll, placer } from './carry'
import {
  goalAfter,
  goalIn,
  ownRows,
  putMedia,
  rowAt,
  sameGoal,
  spacing,
  type Goal,
  type Media,
  type MediaMove,
} from './mediaMoves'
import { dropPlace, nowhere, type Place, type Rows } from './moveBlocks'
import { RowBoxes, rowOn, type Row } from './pictureRows'
import { blockOf, Room, type Load } from './room'

// Drags pictures over a note, from the note itself or as files from the computer. Both find
// their place in the same way, and room.ts shows it. mediaMoves.ts has the rules for the text.

/** What the pointer moves at least between two places, so that a hand that shakes changes nothing. */
const STEADY = 5
/** How close to the ends of a gallery it scrolls, in pixels. */
const NEAR = 40

/** What is carried. */
interface Cargo extends Media {
  /** Whether it can stand beside a picture. */
  joins: boolean
}

interface Found {
  goal: Goal
  row?: Row
  index: number
}

const carriers = new WeakMap<EditorView, Carrier>()

/** Pictures on their way to a place in a note. */
class Carrier {
  private readonly room: Room
  private readonly boxes: RowBoxes
  private readonly places: ReturnType<typeof placer>
  private readonly rows: Rows
  /** What was found last. It can be where the pictures are already, or no place at all. */
  private found: Found | null = null
  private changed = { x: NaN, y: NaN }
  private pointer = { x: 0, y: 0 }
  private isOver = false
  /** Where the pictures go when they are let go now. */
  goal: Goal | null = null

  constructor(
    private readonly view: EditorView,
    private readonly media: Cargo,
    load: Load,
    /** Runs when the note changes meanwhile, and there is no place any more. */
    private readonly lost?: () => void,
  ) {
    this.rows = media.source ? ownRows(view.state, media.source) : nowhere
    this.boxes = new RowBoxes(view)
    this.places = placer(view, () => this.rows, true)
    this.room = new Room(view, load)
    carriers.get(view)?.close()
    carriers.set(view, this)
  }

  /** Shows the place at a point. Tells whether a gallery scrolled there by a distance. */
  over(x: number, y: number, by: number) {
    const { view } = this
    this.pointer = { x, y }
    const found = this.find(x, y)
    const at = { x, y: y + view.scrollDOM.scrollTop }
    const moved = Math.hypot(at.x - this.changed.x, at.y - this.changed.y)
    if (!sameGoal(found?.goal ?? null, this.found?.goal ?? null) && !(moved < STEADY)) {
      this.changed = at
      this.found = found
      this.show()
    }
    return this.scroll(x, by)
  }

  private find(x: number, y: number): Found | null {
    const { view, rows, boxes, places } = this
    const { state } = view
    const { left, right } = view.scrollDOM.getBoundingClientRect()
    if (x < left || x >= right) return null
    const { number } = state.doc.lineAt(view.lineBlockAtHeight(y - view.documentTop).from)
    const row = this.media.joins ? rowOn(view, number) : null
    const at = row && boxes.at(row, this.room.isChanged(row), x, y)
    if (row && typeof at === 'number') {
      places.stop()
      return { goal: goalIn(row.pictures, at), row, index: at }
    }
    const place =
      at === 'above'
        ? dropPlace(state, rows, number - 1, false, true)
        : at === 'below'
          ? dropPlace(state, rows, number, true, true)
          : places.at(y)
    return place && { goal: { place: this.higher(place) }, index: 0 }
  }

  // Above and below a blank line is the same place.
  private higher(place: Place): Place {
    const { state } = this.view
    const isBlank = (n: number) => n >= 1 && n <= state.doc.lines && !/[^ \t>]/.test(state.doc.line(n).text)
    const { after } = place
    if (after < 2 || !isBlank(after) || isBlank(after - 1) || isBlank(after + 1)) return place
    const other = dropPlace(state, this.rows, after - 1, false, true)
    return other?.after === after - 1 && other.prefix === place.prefix && other.box?.from === place.box?.from
      ? other
      : place
  }

  private show(moving?: boolean) {
    const { view, media, found, rows, room } = this
    const move = found && putMedia(view.state, media, found.goal, 'move.drop')
    this.goal = move && found.goal
    if (!found || !move) return room.show(null, moving)
    const { goal, row, index } = found
    if ('place' in goal) {
      const { place } = goal
      room.show({ place, spacing: spacing(view.state, move, place, rows) }, moving)
    } else if (row) room.show({ row, index }, moving)
  }

  // Scrolls a gallery at its ends.
  private scroll(x: number, by: number) {
    const strip = this.goal && this.found?.row?.strip
    if (!strip) return false
    const { left, right } = strip.getBoundingClientRect()
    const way = x < left + NEAR ? -1 : x > right - NEAR ? 1 : 0
    const before = strip.scrollLeft
    if (way) strip.scrollTo({ left: before + way * by, behavior: 'instant' })
    return strip.scrollLeft !== before
  }

  /** The editor drew other lines, or the note changed. */
  follow({ docChanged, geometryChanged, viewportChanged }: ViewUpdate) {
    if (docChanged) {
      this.close()
      return this.lost?.()
    }
    if (!geometryChanged && !viewportChanged) return
    if (this.room.refresh()) return
    // The editor drew the row anew, without the room in it.
    this.found = null
    this.changed = { x: NaN, y: NaN }
    this.over(this.pointer.x, this.pointer.y, 0)
  }

  /** Changes the note, and lets everything slide to where it is then. */
  land(move: MediaMove, landed?: (pictures: HTMLElement[]) => void) {
    this.stop()
    this.room.land(move, landed)
  }

  /** Takes the room away again, unless that happened already. */
  close() {
    if (this.isOver) return
    this.stop()
    this.room.close()
  }

  private stop() {
    this.isOver = true
    this.places.stop()
    if (carriers.get(this.view) === this) carriers.delete(this.view)
  }
}

/** Keeps the room for what is dragged in place while the note scrolls. */
export const followMedia = EditorView.updateListener.of((update) => carriers.get(update.view)?.follow(update))

const NO_PICTURE = [480, 320]
const drawing = (width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`)}`

// The picture of a video, as far as the browser gives it away.
function frameOf(video: HTMLVideoElement) {
  const { videoWidth: width, videoHeight: height } = video
  if (!width) return drawing(...(NO_PICTURE as [number, number]))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    canvas.getContext('2d')!.drawImage(video, 0, 0)
    return canvas.toDataURL('image/jpeg', 0.8)
  } catch {
    return drawing(width, height)
  }
}

/** A picture that only looks like one of the note, or like one that isn't there yet. */
function still(picture?: Element | null) {
  const media = picture?.querySelector<HTMLImageElement | HTMLVideoElement>(':scope > :is(img, video)')
  const image = new Image()
  image.alt = ''
  image.draggable = false
  // It shows at once, and not when the browser gets to it.
  image.decoding = 'sync'
  if (media) {
    image.style.cssText = media.style.cssText
    for (const name of ['width', 'height', 'referrerpolicy']) {
      const value = media.getAttribute(name)
      if (value !== null) image.setAttribute(name, value)
    }
    image.src = media instanceof HTMLVideoElement ? frameOf(media) : media.currentSrc || media.src
  } else {
    const [width, height] = NO_PICTURE
    image.width = width
    image.height = height
    image.style.setProperty('--tall', height + 'px')
    image.style.setProperty('--ratio', String(width / height))
    image.src = drawing(width, height)
  }
  const element = document.createElement('span')
  element.className = media ? 'fr-picture' : 'fr-picture folio-no-picture'
  element.append(image)
  return element
}

// The picture in the place of a block of its own.
function alone(view: EditorView, host: HTMLElement, slot: HTMLElement | null, { from, to }: Span) {
  const picture = (slot ?? host).querySelector('.fr-picture')
  const widget = !slot && host.querySelector(':scope > .fr-widget')
  if (widget) {
    const copy = widget.cloneNode(true) as HTMLElement
    for (const part of copy.querySelectorAll('.fr-block-tools, .fr-handles')) part.remove()
    copy.querySelector('.fr-picture')?.replaceWith(still(picture))
    return copy
  }
  const content = still(picture)
  const copy = blockOf([content])
  // It has its own size again there.
  const size = sizesFor.get(view)?.get(from, 'embed', to)
  const ratio = parseFloat(content.querySelector('img')!.style.getPropertyValue('--ratio')) || 1
  if (size) showPictureSize(copy.querySelector<HTMLElement>('.fr-frame')!, size, ratio)
  return copy
}

/** How large a picture is while it follows the pointer, and how far from that, in pixels. */
const THUMB = { width: 132, height: 96, away: 14 }

/** Lifts a picture out of the note. It stays beside the pointer, where it hides no place. */
function lift(picture: HTMLElement, x: number, y: number) {
  const box = picture.getBoundingClientRect()
  const small = Math.min(1, THUMB.width / box.width, THUMB.height / box.height)
  const element = document.createElement('div'),
    card = document.createElement('div')
  element.className = 'folio-lifted-picture'
  card.append(still(picture).firstElementChild!)
  card.style.width = box.width * small + 'px'
  card.style.height = box.height * small + 'px'
  element.append(card)
  document.body.append(element)
  const move = (x: number, y: number) => {
    element.style.translate = `${x + THUMB.away}px ${y + THUMB.away}px`
  }
  move(x, y)
  const placed = ({ left, top, width }: DOMRect) => {
    const from = element.getBoundingClientRect()
    return { translate: `${left - from.left}px ${top - from.top}px`, scale: width / (box.width * small) }
  }
  if (!isStill()) card.animate({ ...placed(box), offset: 0 }, timing)
  return {
    move,
    /** Lets it fly to where the picture is now. */
    land(target?: Element | null) {
      if (!target || isStill()) return element.remove()
      const rect = target.getBoundingClientRect()
      element.classList.add('is-landing')
      const flight = card.animate({ ...placed(rect), offset: 1 }, { ...timing, fill: 'forwards' })
      flight.finished.then(
        () => element.remove(),
        () => element.remove(),
      )
    },
  }
}

// Drags a picture of the note by pointer. A plain click still selects it.
function dragMedia(
  view: EditorView,
  element: () => HTMLElement | null,
  down: PointerEvent,
  span: () => Span | null,
  joins: boolean,
) {
  let carrier: Carrier | undefined
  let thumb: ReturnType<typeof lift> | undefined
  const source = span()!
  const events = new AbortController()
  const stop = carry(view, down, {
    start() {
      const host = element()
      const picture = host?.querySelector<HTMLElement>('.fr-picture')
      if (!host || !picture || !span()) return
      const slot = host.matches('.fr-strip > .fr-embed') ? host : null
      const load = {
        pictures: [still(picture)],
        block: alone(view, host, slot, source),
        source: element,
      }
      thumb = lift(picture, down.clientX, down.clientY)
      const { state } = view
      const text = state.sliceDoc(source.from, source.to)
      carrier = new Carrier(view, { text, source, joins }, load, () => stop())
      // One that leaves a gallery is drawn on its own soon, and so is the last one there.
      for (const { from, to } of rowAt(state, source.from) ?? [])
        void primeEmbed(state.sliceDoc(from, to), events.signal)
    },
    over(x, y, by) {
      thumb?.move(x, y)
      return carrier?.over(x, y, by) ?? null
    },
    end(dropped) {
      events.abort()
      const { state } = view
      const goal = dropped && carrier?.goal
      const text = state.sliceDoc(source.from, source.to)
      const move = goal && putMedia(state, { text, source }, goal, 'move.drop')
      if (!move) {
        carrier?.close()
        thumb?.land(element()?.querySelector('.fr-picture'))
        return view.focus()
      }
      const by = move.to.from - source.from
      const [edit, ...others] = move.specs
      const sizes = { effects: moveSizes(view, source, (pos) => pos + by), sequential: true }
      carrier!.land({ ...move, specs: [edit, sizes, ...others] }, ([picture]) => {
        thumb?.land(picture)
        // Until it is there, its place is empty.
        if (picture && !isStill()) picture.animate({ opacity: [0, 0] }, timing)
      })
      view.focus()
    },
  })
}

/** Lets the picture of a block, or each picture of a gallery, be dragged elsewhere. */
export function dragPictures({ host, view, source, target: file, pictures, span }: BlockElement) {
  host.addEventListener('pointerdown', (event) => {
    const target = event.target as Element
    if (event.button !== 0 || event.pointerType === 'touch' || !target.closest('.fr-picture')) return
    if (target.closest('button') || view.state.readOnly) return
    const slot = target.closest<HTMLElement>('[data-image-offset]')
    const picture = pictures.find(({ from }) => String(from) === slot?.dataset.imageOffset)
    const place = () => {
      const { from, to } = span()
      if (view.state.sliceDoc(from, to) !== source) return null
      return picture ? { from: from + picture.from, to: from + picture.to } : { from, to }
    }
    const start = place()
    if (!start) return
    // The editor draws the picture anew when it comes back into sight.
    const element = () => {
      if (host.isConnected) return slot ?? host
      const { number, from } = view.state.doc.lineAt(start.from)
      const row = rowOn(view, number)
      if (!row || !picture) return row?.host ?? null
      const offset = start.from - from - (row.pictures[0].from - from)
      return row.host.querySelector<HTMLElement>(`[data-image-offset="${offset}"]`)
    }
    dragMedia(view, element, event, place, !!picture || isPicture(file ?? ''))
  })
}

/** Whether a file shows as a picture or a video in a note. */
const isPictureFile = ({ name, type }: File) => /^(?:image|video)\//.test(type) || picturePath.test(name)

/** Uploads files and gives their Markdown, with where a span is by then. */
type Upload = (
  view: EditorView,
  files: File[],
  span: Span,
  arrive: (text: string, span: Span) => void,
) => Promise<void>

/** Shows where pictures from the computer go while they are held over the note. */
export function fileRoom(view: EditorView, upload: Upload) {
  let carrier: Carrier | undefined
  const scroll = edgeScroll(view, (x, y, by) => carrier?.over(x, y, by))
  function leave() {
    scroll.stop()
    carrier?.close()
    carrier = undefined
  }
  /** Shows the place at the pointer. Tells whether these files have one. */
  function over({ dataTransfer, clientX, clientY }: DragEvent) {
    const { state } = view
    const items = [...(dataTransfer?.items ?? [])]
    // Some browsers only tell what the files are once they are dropped.
    const fits = items.every(({ type }) => !type || /^(?:image|video)\//.test(type))
    // A picture or a diagram that is edited in full size covers the note.
    const isCovered = !!view.dom.querySelector(':scope > .is-big')
    if (!fits || isCovered || state.readOnly || !state.facet(formatting)) return false
    if (!carrier) {
      const count = Math.min(Math.max(items.length, 1), 8)
      const pictures = () => Array.from({ length: count }, () => still())
      const text = Array(count).fill('![](a.png)').join(' ')
      const load = { pictures: pictures(), block: blockOf(pictures()), source: () => null }
      carrier = new Carrier(view, { text, joins: true }, load, leave)
    }
    scroll.to(clientX, clientY)
    return true
  }
  return {
    over,
    leave,
    /** Puts files where they are dropped. Tells whether there is a place for them. */
    drop(files: File[], event: DragEvent) {
      const landing = files.every(isPictureFile) && over(event) && carrier
      const goal = landing && landing.goal
      if (!goal) return false
      scroll.stop()
      carrier = undefined
      const { doc, selection } = view.state
      const end = 'beside' in goal || !goal.place.after ? 0 : doc.line(goal.place.after).to
      const anchor = 'beside' in goal ? goal.beside : { from: end, to: end }
      // The empty frames stay until the pictures are there.
      const arrive = (text: string, span: Span) => {
        const { state } = view
        const now = state.doc === doc ? goal : goalAfter(state, goal, span.from)
        const move = now && putMedia(state, { text }, now, 'input.upload')
        if (!move) return
        const [{ selection: pictures, scrollIntoView: _, ...edit }, ...others] = move.specs
        // Whoever went on writing meanwhile stays there.
        const follows = view.hasFocus && state.selection.eq(selection)
        const specs = [{ ...edit, selection: follows ? pictures : undefined }, ...others]
        landing.land({ ...move, specs })
      }
      view.focus()
      void upload(view, files, anchor, arrive).finally(() => landing.close())
      return true
    },
  }
}
