import type { EditorView } from '@codemirror/view'
import { isStill, timing } from '../../ui/motion'
import { FRAME_ROOM } from '../folding/folds'
import { framesOf } from '../folding/foldMotion'
import { ghostOf } from '../parts/ghost'
import { COLUMN } from '../text/lists'
import type { MediaMove, Spacing } from './mediaMoves'
import { foldsAround, type Place } from './moveBlocks'
import { rowOn, type Row } from './pictureRows'

// Makes room in a note for pictures that are dragged over it: a pale copy shows them in their
// place, and the rest moves aside. The note itself changes once they are let go. Until then its
// lines only look moved, so the editor doesn't lay them out anew, and the page doesn't scroll.
// The pictures of a row are really rearranged, inside the element of that row.

/** Where a copy shows: in front of a picture of a row, or between two lines. */
export type Spot = { row: Row; index: number } | { place: Place; spacing: Spacing }

/** What is dragged, as it looks in the note. */
export interface Load {
  /** The pictures, as elements that nothing else needs. */
  pictures: HTMLElement[]
  /** All of them as a block of their own. */
  block: HTMLElement
  /** The element that shows them in the note now, or their part of a gallery. */
  source: () => HTMLElement | null
}

// Puts pictures side by side, as render.ts does.
function stripOf(pictures: readonly HTMLElement[]) {
  const strip = document.createElement('span')
  strip.className = 'fr-strip'
  strip.append(...pictures.map(slotOf))
  return strip
}
function slotOf(picture: HTMLElement) {
  const slot = document.createElement('span'),
    media = document.createElement('span')
  slot.className = 'fr-embed'
  media.className = 'fr-media'
  media.append(picture)
  slot.append(media)
  return slot
}
// The elements around a block, as render.ts makes them.
function widgetOf(kind: 'embed' | 'gallery', content: HTMLElement) {
  let inner = content
  for (const name of ['fr-body', 'fr-frame', `fr-widget fr-${kind}`]) {
    const outer = document.createElement('span')
    outer.className = name
    outer.append(inner)
    inner = outer
  }
  return inner
}
/** Pictures as a block of their own. */
export const blockOf = (pictures: readonly HTMLElement[]) =>
  pictures.length > 1 ? widgetOf('gallery', stripOf(pictures)) : widgetOf('embed', slotOf(pictures[0]))

const SLIDE = 'folio-room'
const stop = (element: Element) => {
  for (const animation of element.getAnimations()) if (animation.id === SLIDE) animation.cancel()
}
const across = (x: number, y: number) => `${x}px ${y}px`

// How far an element looks moved now.
const offsetOf = (element: Element) => parseFloat(getComputedStyle(element).translate.split(' ')[1]) || 0

/** Lets a picture come from where it was, in the size that it had. */
function slide(element: HTMLElement, before: DOMRect) {
  const now = element.getBoundingClientRect()
  const x = before.left - now.left,
    y = before.top - now.top
  const wide = before.width / now.width,
    high = before.height / now.height
  if (!now.width || !now.height || (Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(wide - 1) < 0.01)) return
  element.animate(
    { transformOrigin: ['0 0', '0 0'], translate: [across(x, y), '0 0'], scale: [`${wide} ${high}`, '1 1'] },
    { ...timing, id: SLIDE },
  )
}
const addressOf = (picture: HTMLElement) =>
  picture.querySelector<HTMLImageElement | HTMLVideoElement>('img, video')?.src ?? ''
const appear = (element: Element) => element.animate({ opacity: 0, offset: 0 }, { ...timing, id: SLIDE })

/** The lines that the editor shows, with the positions where they start. */
const linesOf = (view: EditorView) =>
  Array.from(view.contentDOM.children, (element) => ({
    element,
    from: view.posAtDOM(element),
    box: element.getBoundingClientRect(),
  }))
/** The line at a height of the screen. */
const lineAt = <Line extends { box: DOMRect }>(lines: Line[], y: number) =>
  lines.findLast(({ box }) => box.top <= y + 1)

interface Held {
  y: number
  grown: number
  hidden: boolean
  animation?: Animation
}

export class Room {
  private readonly ghost: HTMLElement
  private readonly slots: HTMLElement[]
  private spot: Spot | null = null
  /** The copy between two lines, and what it looks like. */
  private copy?: { element: HTMLElement; look: string; overlap: number }
  /** What brings the rows back that were rearranged. */
  private undo: (() => void)[] = []
  /** How much higher rows are now, by the numbers of their lines. */
  private grown = new Map<number, number>()
  private readonly held = new Map<Element, Held>()
  /** The lines of rows that were rearranged at some time, and the rows that are now. */
  private readonly touched = new Set<HTMLElement>()
  private readonly changed = new Set<HTMLElement>()
  /** The rows that single pictures would become. */
  private readonly rows = new WeakMap<HTMLElement, HTMLElement>()

  constructor(
    private readonly view: EditorView,
    private readonly load: Load,
  ) {
    this.ghost = ghostOf(view)
    view.scrollDOM.append(this.ghost)
    this.slots = load.pictures.map(slotOf)
    for (const slot of this.slots) slot.classList.add('folio-room-copy')
    this.mark()
  }

  /** Shows the pictures at a spot, or where they are in the note. */
  show(spot: Spot | null, moving = !isStill()) {
    const { view, slots } = this
    const source = this.load.source()
    const home = !this.spot && source?.querySelector('.fr-picture')?.getBoundingClientRect()
    const strips = [...view.contentDOM.querySelectorAll('.fr-strip')].map(
      (strip) => [strip, strip.scrollLeft] as const,
    )
    const pictures = () =>
      [...this.touched].flatMap((line) => [...line.querySelectorAll<HTMLElement>('.fr-picture')])
    const next = spot && 'row' in spot ? spot.row : null
    if (next) this.touched.add(next.line)
    if (source) this.touched.add(source.closest<HTMLElement>('.cm-content > *') ?? source)
    const before = new Map(pictures().map((one) => [one, one.getBoundingClientRect()]))
    const copied = this.copy?.element
    const from = copied?.isConnected ? copied.getBoundingClientRect() : null

    this.restore()
    this.spot = spot
    this.mark()
    const slot = spot && source?.closest('.fr-strip') ? source : null
    const lineOf = (element: HTMLElement) => view.state.doc.lineAt(view.posAtDOM(element)).number
    if (slot && slot.closest('.cm-content > *') !== next?.line)
      this.arrange(slot.closest<HTMLElement>('.folio-rendered, .folio-row-in-text')!, lineOf(slot), () =>
        this.takeOut(slot),
      )
    if (next && spot && 'row' in spot)
      this.arrange(next.host, next.number, () => {
        const back = slot && next.host.contains(slot) ? this.takeOut(slot) : null
        const putBack = this.putIn(next, spot.index)
        return () => {
          putBack()
          back?.()
        }
      })
    for (const [strip, left] of strips)
      if (strip.scrollLeft !== left) strip.scrollTo({ left, behavior: 'instant' })
    if (next && spot && 'row' in spot) this.showEnd(next, spot.index)
    this.place(moving)
    if (!moving) return

    const [copy] = slots
    if (home && next && source && next.host.contains(source))
      before.set(copy.querySelector<HTMLElement>('.fr-picture')!, home)
    for (const picture of pictures()) stop(picture)
    for (const picture of pictures()) {
      const old = before.get(picture)
      if (old?.width) slide(picture, old)
      else if (picture.closest('.folio-room-copy') || (!spot && source?.contains(picture))) appear(picture)
    }
    const shown = this.copy?.element
    if (!shown?.isConnected) return
    stop(shown)
    const now = shown.getBoundingClientRect()
    if (!from || shown !== copied) appear(shown)
    else if (Math.abs(from.top - now.top) >= 1)
      shown.animate({ translate: [across(0, from.top - now.top), '0 0'] }, { ...timing, id: SLIDE })
  }

  /** Shows the same spot after the editor drew other lines or measured them anew. */
  refresh() {
    const { spot } = this
    if (spot && 'row' in spot && !spot.row.host.isConnected) return false
    this.mark()
    this.place(false)
    return true
  }

  // The elements of the pictures in their place.
  private get shown() {
    const copies = this.copy?.element.isConnected ? this.copy.element : null
    return copies
      ? [...copies.querySelectorAll<HTMLElement>('.fr-picture')]
      : this.slots.flatMap((slot) =>
          slot.isConnected ? slot.querySelector<HTMLElement>('.fr-picture')! : [],
        )
  }

  /** Whether a row looks other than it is. */
  isChanged({ host }: Row) {
    return this.changed.has(host)
  }

  /** Takes the room away, at once or in motion. */
  close(moving = !isStill()) {
    if (moving) this.show(null)
    else {
      this.restore()
      this.spot = null
      this.place(false)
    }
    this.load.source()?.classList.remove(LIFTED, AWAY)
    this.ghost.remove()
    const { held } = this
    const end = () => {
      for (const { animation } of held.values()) animation?.cancel()
      held.clear()
    }
    if (moving) setTimeout(end, timing.duration)
    else end()
  }

  /**
   * Makes the edit that puts the pictures in their place. Everything slides there from where it
   * looks to be, and the pictures stay where their copies were. `landed` gets their elements.
   */
  land({ specs, to: { from, to } }: MediaMove, landed?: (pictures: HTMLElement[]) => void) {
    const { view } = this
    const { contentDOM, scrollDOM } = view
    const before = linesOf(view)
    const partsOf = (frame: Element) => Array.from(frame.children, (part) => part.getBoundingClientRect())
    const frames = new Map(
      Array.from(framesOf(view), (frame) => {
        const { top, height } = frame.getBoundingClientRect()
        return [lineAt(before, top)?.from, { height, parts: partsOf(frame) }]
      }),
    )
    const [copy] = this.shown.map((picture) => picture.getBoundingClientRect())
    const away = this.spot && this.load.source()
    const all = () => [...contentDOM.querySelectorAll<HTMLElement>('.fr-picture')]
    const old = new Set(all())
    // An edit draws the other pictures of a row anew.
    const known = new Map<string, DOMRect[]>()
    for (const picture of old) {
      if (away?.contains(picture) || picture.closest('.folio-room-copy')) continue
      const address = addressOf(picture)
      known.set(address, [...(known.get(address) ?? []), picture.getBoundingClientRect()])
    }
    this.close(false)
    const edit = view.state.update(...specs)
    view.dispatch(edit)
    const { newDoc: next, changes } = edit
    const back = changes.invertedDesc
    // Until the next frame, the new elements are there, and nothing was painted.
    requestAnimationFrame(() => {
      if (view.state.doc !== next || !view.dom.isConnected) return landed?.([])
      for (const picture of all())
        if (!old.has(picture)) picture.querySelector('img')?.setAttribute('decoding', 'sync')
      const row = rowOn(view, next.lineAt(from).number)
      const pictures = row ? [...row.host.querySelectorAll<HTMLElement>('.fr-picture')] : []
      const mine = pictures.filter((_, i) => row!.pictures[i]?.from >= from && row!.pictures[i].to <= to)
      const [first] = mine
      if (first && copy) scrollDOM.scrollTop += first.getBoundingClientRect().top - copy.top
      if (!isStill()) {
        const screen = scrollDOM.getBoundingClientRect()
        const slideBy = (element: Element, by: number, { top, bottom } = element.getBoundingClientRect()) => {
          if (Math.abs(by) < 1 || Math.min(top, top + by) > screen.bottom) return
          if (Math.max(bottom, bottom + by) < screen.top) return
          element.animate({ translate: [across(0, by), '0 0'] }, { ...timing, id: SLIDE })
        }
        // Lines come from where their text was. The editor can show it in other elements now.
        const tops = new Map(before.map(({ from, box }) => [from, box.top]))
        let by = 0
        const lines = linesOf(view).map((line) => {
          const top = tops.get(back.mapPos(line.from, 1))
          if (line.element === row?.line && first && copy) by = copy.top - first.getBoundingClientRect().top
          else if (top !== undefined) by = top - line.box.top
          return { ...line, by }
        })
        for (const { element, by, box } of lines) slideBy(element, by, box)
        for (const element of scrollDOM.querySelectorAll('.cm-gutterElement, .folio-editor-heading')) {
          const { top } = element.getBoundingClientRect()
          slideBy(element, (lineAt(lines, top) ?? lines[0]).by)
        }
        for (const frame of framesOf(view)) {
          const { top, height } = frame.getBoundingClientRect()
          const line = lineAt(lines, top)
          if (!line) continue
          const was = frames.get(back.mapPos(line.from, 1))
          const parts = partsOf(frame)
          slideBy(frame, line.by)
          if (!was) continue
          if (Math.abs(was.height - height) >= 1)
            frame.animate({ height: [was.height + 'px', height + 'px'] }, timing)
          // Tools that stick to the edge of the screen don't move with their frame.
          parts.forEach((part, i) => {
            const old = was.parts[i]
            if (part.height && old?.height) slideBy(frame.children[i], old.top - part.top - line.by, part)
          })
        }
        for (const picture of all()) {
          const was = !old.has(picture) && !mine.includes(picture) && known.get(addressOf(picture))?.shift()
          if (was) slide(picture, was)
        }
      }
      landed?.(mine)
    })
  }

  // What stands in the note or beside a line of it.
  private elements() {
    const { contentDOM, scrollDOM } = this.view
    return [
      ...contentDOM.children,
      ...scrollDOM.querySelectorAll('.cm-gutterElement'),
      ...framesOf(this.view),
    ]
  }

  // In its own place, a picture is as pale as a copy of it. It isn't there while that shows.
  private mark() {
    const source = this.load.source()
    source?.classList.toggle(LIFTED, !this.spot)
    source?.classList.toggle(AWAY, !!this.spot)
  }

  private restore() {
    for (const undo of this.undo.reverse()) undo()
    this.undo = []
    this.grown.clear()
    this.changed.clear()
  }

  // Rearranges the pictures of a row, which stays as high for the editor.
  private arrange(host: HTMLElement, number: number, change: () => () => void) {
    const { height } = host.getBoundingClientRect()
    const undo = change()
    const natural = host.getBoundingClientRect().height
    host.style.height = height + 'px'
    host.classList.add('folio-in-room')
    this.changed.add(host)
    this.grown.set(number, Math.max(0, natural - height))
    this.undo.push(() => {
      undo()
      host.style.height = ''
      host.classList.remove('folio-in-room')
    })
  }

  private takeOut(slot: HTMLElement) {
    slot.style.display = 'none'
    return () => {
      slot.style.display = ''
    }
  }

  // Puts the copies into a row. A single picture becomes one meanwhile.
  private putIn({ host, strip }: Row, index: number) {
    const { slots } = this
    const remove = () => slots.forEach((slot) => slot.remove())
    if (strip) {
      const others = [...strip.children]
      if (others[index]) others[index].before(...slots)
      else strip.append(...slots)
      return remove
    }
    const picture = host.querySelector<HTMLElement>('.fr-picture')!
    const media = picture.parentElement!
    const content = [...host.childNodes]
    let row = this.rows.get(host)
    if (!row) this.rows.set(host, (row = widgetOf('gallery', stripOf([picture]))))
    else row.querySelector('.fr-media')!.append(picture)
    row.querySelector('.fr-strip')![index ? 'append' : 'prepend'](...slots)
    const inText = host.classList.contains('folio-picture-in-text')
    if (inText) host.classList.replace('folio-picture-in-text', 'folio-row-in-text')
    host.replaceChildren(row)
    return () => {
      remove()
      media.append(picture)
      host.replaceChildren(...content)
      if (inText) host.classList.replace('folio-row-in-text', 'folio-picture-in-text')
    }
  }

  // A place at an end of a row can be out of sight. The row scrolls no further than it has to.
  private showEnd({ host, pictures }: Row, index: number) {
    if (index > 0 && index < pictures.length) return
    const strip = host.querySelector('.fr-strip')!.getBoundingClientRect()
    const copy = this.slots[0].getBoundingClientRect()
    const by =
      copy.left < strip.left
        ? copy.left - strip.left
        : Math.max(0, Math.min(copy.right - strip.right, copy.left - strip.left))
    host.querySelector('.fr-strip')!.scrollBy({ left: by, behavior: 'instant' })
  }

  // Moves the lines, and what is beside them.
  private place(moving: boolean) {
    const { view, spot, held } = this
    const { doc } = view.state
    const top = view.documentTop
    const block = (n: number) => view.lineBlockAt(doc.line(n).from)
    // From which height on everything is further up or down, and by how much.
    const steps: { y: number; by: number }[] = []
    const gone: { top: number; bottom: number }[] = []
    for (const [number, by] of this.grown) if (by >= 1) steps.push({ y: top + block(number).bottom, by })
    if (spot && 'place' in spot) {
      for (const number of spot.spacing.gone) {
        const line = block(number)
        gone.push({ top: top + line.top, bottom: top + line.bottom })
        steps.push({ y: top + line.bottom, by: line.top - line.bottom })
      }
      const { after } = spot.place
      const y = top + (after ? block(after).bottom : 0)
      const { element, overlap } = this.copyAt(spot)
      const above = steps.reduce((sum, step) => sum + (step.y <= y + 1 ? step.by : 0), 0)
      const screen = view.scrollDOM.getBoundingClientRect()
      element.style.top = y + above - overlap - screen.top + view.scrollDOM.scrollTop + 'px'
      steps.push({ y, by: element.getBoundingClientRect().height - overlap })
    } else {
      this.copy = undefined
      this.ghost.replaceChildren()
    }
    const at = (y: number) => steps.reduce((sum, step) => sum + (step.y <= y ? step.by : 0), 0)

    for (const element of held.keys()) if (!element.isConnected) held.delete(element)
    const frames = new Set<Element>(framesOf(view))
    const next = this.elements().map((element) => {
      const old = held.get(element)
      const offset = old ? offsetOf(element) : 0
      const { top, height } = element.getBoundingClientRect()
      const start = top - offset
      const middle = start + height / 2
      if (!frames.has(element)) {
        const hidden = gone.some((line) => middle > line.top && middle < line.bottom)
        return { element, old, offset, height, y: at(middle), grown: 0, hidden }
      }
      // A frame around lines is as high as they are.
      const natural = parseFloat((element as HTMLElement).style.height) || height
      const y = at(start + 1)
      return { element, old, offset, height, y, grown: at(start + natural - 1) - y, natural, hidden: false }
    })
    for (const { element, old, offset, height, natural = height, y, grown, hidden } of next) {
      if (old ? old.y === y && old.grown === grown && old.hidden === hidden : !y && !grown && !hidden) {
        if (!old) held.set(element, { y, grown, hidden })
        continue
      }
      const look: Keyframe = hidden ? { visibility: 'hidden' } : {}
      const start: Keyframe = { translate: across(0, offset), ...look }
      const frame: Keyframe = { translate: across(0, y), ...look }
      if (grown || old?.grown) {
        start.height = height + 'px'
        frame.height = natural + grown + 'px'
      }
      const animation = element.animate([start, frame], {
        ...timing,
        duration: moving ? timing.duration : 0,
        fill: 'forwards',
      })
      old?.animation?.cancel()
      held.set(element, { y, grown, hidden, animation })
    }
  }

  // The copy between two lines. In a quote it continues that, so it looks like a line of it.
  private copyAt({ place, spacing }: Extract<Spot, { place: Place }>) {
    const { view, ghost } = this
    const { doc } = view.state
    const { prefix, after, box } = place
    const inside = !!box && !!after && after >= doc.lineAt(box.from).number
    const near = prefix.includes('>') ? this.lineAt(inside ? after : after + 1) : null
    const isTail = inside && !!near?.classList.contains(TAIL)
    const [, list] = /([^>]*)$/.exec(prefix.replace(/> /g, '>'))!
    const inset = foldsAround(view.state, after) * FRAME_ROOM
    let element: HTMLElement
    if (near) {
      element = document.createElement('div')
      element.className = near.className
      element.style.cssText = near.style.cssText
      element.classList.remove('folio-callout-head', 'folio-blank', 'fr-caret-start', 'fr-caret-end')
      if (!list) element.classList.remove('folio-li')
      element.classList.toggle(TAIL, isTail)
      element.style.textIndent = '0'
    } else {
      element = document.createElement('div')
      element.className = 'folio-rendered'
      if (list) {
        element.classList.add('folio-list-media')
        element.style.setProperty('--li-pad', list.length * COLUMN + 'em')
      }
      if (inset) {
        element.classList.add('folio-inset')
        element.style.setProperty('--inset', inset + 'px')
      }
    }
    const look = `${near ? 'line' : 'block'} ${element.className} ${element.style.cssText}`
    // The end of a callout has some space below its text, which is below the copy now.
    const overlap = isTail && near ? parseFloat(getComputedStyle(near).paddingBottom) || 0 : 0
    if (this.copy?.look !== look || !this.copy.element.isConnected) {
      const { block } = this.load
      if (near) {
        const host = document.createElement('span')
        const isRow = block.classList.contains('fr-gallery')
        host.className = `folio-inline-rendered folio-${isRow ? 'row' : 'picture'}-in-text`
        host.append(block)
        element.append(host)
      } else element.append(block)
      const outer = document.createElement('div')
      outer.className = 'folio-room-copy'
      outer.append(element)
      ghost.replaceChildren(outer)
      this.copy = { element: outer, look, overlap }
    }
    const { element: outer } = this.copy
    const line = outer.firstElementChild as HTMLElement
    const inner = line.firstElementChild as HTMLElement
    // New blank lines are as high as their text would be. In a quote they are a part of it.
    ;(near ? outer : inner).style.marginBlock = ''
    const spaced = near ? inner : line
    spaced.style.marginTop = spacing.above ? `${spacing.above}em` : ''
    spaced.style.marginBottom = spacing.below ? `${spacing.below}em` : ''
    this.copy.overlap = overlap
    return this.copy
  }

  private lineAt(number: number) {
    const { view } = this
    const { doc } = view.state
    if (number < 1 || number > doc.lines) return null
    const { node } = view.domAtPos(doc.line(number).from)
    const element = node instanceof HTMLElement ? node : node.parentElement
    return element?.closest<HTMLElement>('.cm-line') ?? null
  }
}

const LIFTED = 'folio-lifted'
const AWAY = 'folio-away'
const TAIL = 'folio-callout-tail'
