import { isolateHistory } from '@codemirror/commands'
import { repositionTooltips, EditorView, type ViewUpdate } from '@codemirror/view'
import { createElement } from 'react'
import type { Entry } from '../../api'
import { errorMessage } from '../../lib/errors'
import { sameBox, whole, withRatio, type Box, type Size } from '../../ui/crop'
import { isStill, timing } from '../../ui/motion'
import { shortcutLetter } from '../../ui/shortcuts'
import { leaveText } from '../../ui/takeFocus'
import { smallScreen } from '../../ui/useMediaQuery'
import { editablePicture, imageTarget } from '../media/imageReference'
import { primePicture } from '../media/picture'
import { resizeBlock, sizesFor } from '../render/layout'
import { leaveView, showEditorTools } from '../render/openView'
import { pointerDrag } from '../parts/pointerDrag'
import { appBars, atTop, glideTools, placeAtTop, placeBelow } from '../parts/toolbar'
import { comeFrom, leaving } from '../parts/flight'
import { render, renderNow, unmount } from '../parts/reactWidget'
import { follow, maximum, type BlockSize } from '../parts/resize'
import { openView, workspace } from '../text/presentation'
import { setView } from '../text/reveal'
import type { Span } from '../text/textChanges'
import { colors, isOwn, keepColor, lastColors } from './colors'
import { renderPicture, sizes, unitOf, type Picture } from './drawing'
import { DrawingBoard, untouched, type BoardState } from './drawingBoard'
import { isUnedited, type Edits } from './drawingFile'
import { isForMarks, pens, ratios, shapes, tools, type Mode, type Ratio } from './drawingTools'
import { shownPart, type Layout } from './pictureLayout'
import { PictureLayers, PictureTools } from './PictureTools'
import {
  allOf,
  between,
  inside,
  nextZoom,
  reveal,
  windowOf,
  zoomAt,
  type Frame,
  type View,
} from './pictureView'
import { Pipette } from './pipette'
import { followGestures, type Place } from './zoomGestures'
import './pictureEditor.css'

export interface EditorState extends BoardState {
  mode: Mode
  /** The pen and the shape that were used last. */
  pen: Mode
  shape: Mode
  color: string
  /** The own colors that were used last, and those on the picture. */
  last: string[]
  /** Whether a color is being mixed in the toolbar, or taken from the picture. */
  mixing: boolean
  picking: boolean
  size: number
  /** Whether it covers the page. */
  big: boolean
  /** Whether it can be in its place in the note. */
  fits: boolean
  ratio: Ratio
  /** The crop while it is dragged. */
  draft?: Box
  /** How many times larger the picture is than with all of it in view. */
  zoom: number
  /** Whether the space bar is down, with which any tool moves the picture. */
  holding: boolean
  message: string
  failed: boolean
}

// How large a picture has to be on the page to be edited in its place.
const least = { width: 280, height: 130 }
/** Between the toolbar and what it is for. */
const GAP = 8
const isNarrow = () => matchMedia(smallScreen).matches
/** How far an arrow key moves the picture. */
const STEP = 60
const arrows: Record<string, [number, number]> = {
  ArrowLeft: [-STEP, 0],
  ArrowRight: [STEP, 0],
  ArrowUp: [0, -STEP],
  ArrowDown: [0, STEP],
}

/**
 * A picture that is open for drawing and cropping: its place in the note or over the page, its
 * toolbar, and how the edited copy gets into the note, as one step to undo.
 */
export class PictureEditor {
  /** Has the picture. It keeps its element when the block gets another one in the note. */
  readonly element = document.createElement('div')
  readonly board: DrawingBoard
  readonly ready: Promise<void>
  private readonly stage = document.createElement('div')
  private readonly layer = document.createElement('div')
  private readonly listeners = new Set<() => void>()
  private readonly closing = new AbortController()
  private pipette?: Pipette
  private readonly props
  private state: EditorState
  /** Where the picture is in the note now, and its Markdown. */
  private span: Span | null = null
  private quote = ''
  /** How large it was shown before, as pixels of the page for each one of the picture. */
  private scale = 1
  /** The middle of the picture as it was then, from the left of the page. */
  private center = 0
  /** The part of the picture that is in view, or nothing for all of it. */
  private seen?: View
  private frame: Frame = { part: whole({ width: 1, height: 1 }), scale: 1, room: { width: 1, height: 1 } }
  /** Whether the frame is one over the page. */
  private wide = false
  /** The height that the toolbar takes from the page. */
  private toolsRoom = 0
  /** Where it glides to, and the frame of the animation. */
  private goal?: View
  private gliding = 0
  /** The tool that was in use before the zoom. */
  private former: Mode = 'pen'
  /** How wide the note will show what is kept, while that is saved. */
  private kept?: number
  private phase: 'coming' | 'open' | 'saving' | 'closed' = 'coming'
  private keeps = true
  /** Whether the note was closed meanwhile, and which of its links to the picture this was. */
  private gone = false
  private before = 0
  /** The edited copy that was stored, and what is on it. */
  private copy?: { drawn: string; entry: Entry }

  constructor(
    private readonly view: EditorView,
    readonly picture: Picture,
    /** The file that the note shows. */
    private readonly entry: Entry,
    private readonly closed: (editor: PictureEditor) => void,
  ) {
    this.props = view.state.facet(workspace)!.props
    this.state = {
      ...untouched,
      layout: picture.edits.layout,
      mode: 'pen',
      pen: 'pen',
      shape: 'line',
      color: colors[0][0],
      last: [],
      mixing: false,
      picking: false,
      size: 1,
      big: false,
      fits: false,
      ratio: 'Free',
      zoom: 1,
      holding: false,
      message: picture.lost
        ? 'The original of this picture is no longer in the vault. New edits go on top of the saved copy.'
        : '',
      failed: false,
    }
    const { element, stage, layer } = this
    element.className = 'picture-editor'
    element.tabIndex = -1
    element.role = 'group'
    element.ariaLabel = 'Picture'
    stage.className = 'picture-stage'
    const host = document.createElement('div')
    stage.append(host, layer)
    element.append(stage)
    element.addEventListener('keydown', (event) => this.press(event))
    // The note doesn't see what happens here, such as a click beside a block.
    for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click', 'dblclick', 'contextmenu'])
      element.addEventListener(type, (event) => event.stopPropagation())
    element.addEventListener('contextmenu', (event) => event.preventDefault())
    // Whoever goes on with the picture has the color.
    stage.addEventListener('pointerdown', () => this.mix(false), { capture: true })
    // The middle button moves the picture, whatever the tool.
    stage.addEventListener('pointerdown', (event) => event.button === 1 && this.grab(event))
    stage.addEventListener('mousedown', (event) => event.button === 1 && event.preventDefault())
    this.board = new DrawingBoard(host, element, picture, this.style, (state) => {
      const { color, layout } = this.state
      if (!this.isSamePart(layout, state.layout)) this.stopZoom()
      // It brings the color of what is selected, which can then be changed a little.
      this.set(state)
      if (this.state.color !== color) this.board.use(this.style)
      this.pipette?.refresh()
      this.fit()
    })
    this.ready = this.board.ready.then(() => this.set({ last: lastColors(this.board.colors) }))
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  readonly getState = () => this.state
  private set(change: Partial<EditorState>) {
    this.state = { ...this.state, ...change }
    for (const listener of this.listeners) listener()
  }

  /* Its place */

  /** The block that shows the picture in the note, if it has one of its own there. */
  private get slot() {
    const { view, span } = this
    if (!span) return null
    const line = view.state.doc.lineAt(span.from)
    for (const host of view.contentDOM.querySelectorAll<HTMLElement>('.folio-rendered')) {
      const at = view.posAtDOM(host)
      if (at >= line.from && at <= span.from)
        return host.querySelector<HTMLElement>(':scope > .fr-embed > .fr-frame')
    }
    return null
  }

  /** The picture as the note shows it, also one of a gallery. */
  private get shown() {
    const { view, span, slot } = this
    if (!span) return null
    const inside = '.fr-picture > img'
    if (slot) return slot.querySelector<HTMLImageElement>(inside)
    for (const one of view.contentDOM.querySelectorAll<HTMLElement>('[data-image-offset]')) {
      const host = one.closest('.folio-rendered')
      if (host && view.posAtDOM(host) + Number(one.dataset.imageOffset) === span.from)
        return one.querySelector<HTMLImageElement>(inside)
    }
    return null
  }

  /** Shows the editor. The note already has the picture open, which is at this place. */
  open({ from, to }: Span) {
    const { view, element, stage, layer, picture } = this
    this.span = { from, to }
    this.quote = view.state.sliceDoc(from, to)
    this.phase = 'open'
    render(layer, createElement(PictureLayers, { editor: this }))
    const slot = this.slot
    const image = slot?.querySelector('.fr-picture > img')?.getBoundingClientRect()
    const page = view.dom.getBoundingClientRect()
    if (image?.width) {
      this.scale = image.width / shownPart(picture.size, this.state.layout).width
      this.center = (image.left + image.right) / 2 - page.left
    }
    const fits =
      !!image &&
      !isNarrow() &&
      page.width >= 520 &&
      image.width >= least.width &&
      image.height >= least.height &&
      image.height <= page.height * 0.86
    this.set({ fits, big: !fits })
    // The picture gets the room that the toolbar leaves, so that is there first.
    this.showTools()
    this.put()
    if (!fits) {
      const { shown } = this
      comeFrom(element, stage, shown?.getBoundingClientRect(), stage.getBoundingClientRect())
      if (shown && !isStill()) shown.animate({ opacity: [0, 0] }, timing)
    }
    const resized = new ResizeObserver(() => {
      this.fit()
      repositionTooltips(view)
    })
    resized.observe(view.dom)
    const { signal } = this.closing
    signal.addEventListener('abort', () => resized.disconnect())
    // A page that goes away takes along what isn't saved.
    window.addEventListener('beforeunload', (event) => this.state.dirty && event.preventDefault(), { signal })
    followGestures(this.element, { zoomBy: this.zoomBy, moveBy: this.moveBy, begin: this.beginPinch }, signal)
    const letGo = () => this.state.holding && this.set({ holding: false })
    window.addEventListener('keyup', (event) => event.key === ' ' && letGo(), { signal })
    window.addEventListener('blur', letGo, { signal })
    this.board.use(this.style)
    this.focus()
  }

  // The editor covers the page, or lies in the block in place of its picture.
  private put() {
    const { element, view, state } = this
    element.classList.toggle('is-big', state.big)
    const place = state.big ? view.dom : this.slot
    // CodeMirror takes a block away that is far from what is on the screen.
    if (!place) return element.remove()
    if (element.parentElement !== place) place.append(element)
    this.fit()
    repositionTooltips(view)
  }

  readonly expand = () => {
    const { element, stage, state } = this
    this.board.endText()
    this.mix(false)
    const from = stage.getBoundingClientRect()
    const leave = state.big ? this.leavePage() : undefined
    this.set({ big: !state.big })
    this.put()
    if (leave) leave(stage)
    else comeFrom(element, stage, from, stage.getBoundingClientRect())
    glideTools(this.view)
    this.focus()
  }

  /**
   * Takes a picture of the editor over the page, before that closes or goes back into the note.
   * The result lets it go to its place there.
   */
  private leavePage() {
    const { element, stage, state } = this
    const from = stage.getBoundingClientRect()
    const leave = leaving(element, stage)
    // The note shows neither a detail of the picture nor what the crop leaves out.
    const isSame = state.zoom === 1 && state.mode !== 'crop'
    return (place: Element | null) => leave(from, isSame ? place?.getBoundingClientRect() : undefined, place)
  }

  /** Gives the picture the size that there is room for. */
  private fit() {
    const { board, element, state, view } = this
    if (!element.parentElement || this.phase === 'closed') return
    const part = board.shown
    const { width, height } = part
    const page = view.dom.getBoundingClientRect()
    let scale: number
    let room: Size | undefined
    if (state.big) {
      const { top: bar, bottom } = appBars(view)
      // What the toolbar opens lies over the picture, which stays as it is. So it does while it is
      // saved, when the toolbar is gone.
      if (this.tools) this.toolsRoom = this.toolsHeight - (this.shelf?.offsetHeight ?? 0)
      const top = atTop(bar) + GAP + this.toolsRoom
      element.style.padding = `${top}px 0 ${bottom}px`
      const edge = 2 * (isNarrow() ? 16 : 28)
      // A part of it can have the page up to the sides.
      room = { width: page.width, height: Math.max(1, page.height - top - bottom) }
      // Small pictures may grow to twice their size.
      scale = Math.min((room.width - edge) / width, (room.height - edge) / height, 2)
    } else if (this.kept) {
      element.style.padding = ''
      scale = this.kept / width
    } else {
      element.style.padding = ''
      const block = element.closest<HTMLElement>('.folio-rendered')
      const most = Math.max(block?.clientWidth ?? 0, this.scale * width * +(state.mode !== 'crop'))
      scale = Math.min(this.scale, most / width)
      // All of the frame can be reached.
      if (state.mode === 'crop') scale = Math.min(scale, this.room.height / height)
    }
    scale = Math.max(scale, 0.01)
    room ??= { width: width * scale, height: height * scale }
    const { frame: before, seen, wide } = this
    this.frame = { part, scale, room }
    this.wide = state.big
    // What is larger keeps its size while the page gets another one, such as for a keyboard.
    if (seen && seen.zoom > 1 && wide && state.big && sameBox(part, before.part))
      this.seen = { ...seen, zoom: (seen.zoom * before.scale) / scale }
    const { caret } = board
    if (caret && this.seen) this.seen = reveal(this.frame, this.inView, caret)
    this.show()
  }

  private get tools() {
    return this.view.dom.querySelector<HTMLElement>('.folio-edit-tools.is-picture')
  }
  private get shelf() {
    return this.tools?.querySelector<HTMLElement>('.picture-shelf')
  }
  private get toolsHeight() {
    return this.tools?.offsetHeight ?? 0
  }
  // The part of the page that a picture has in the note, with its toolbar below it.
  private get room() {
    const { top, bottom } = appBars(this.view)
    const page = this.view.dom.getBoundingClientRect()
    const start = page.top + top + 2 * GAP
    const end = page.bottom - bottom - 14 - this.toolsHeight - GAP
    return { top: start, bottom: end, height: Math.max(80, end - start) }
  }
  // Scrolls only as far as it takes to see the picture and its toolbar, if that is possible.
  private makeRoom() {
    if (this.state.big) return
    const { top, bottom } = this.stage.getBoundingClientRect()
    const { room } = this
    const down = Math.min(bottom - room.bottom, top - room.top)
    const by = down > 0 ? down : Math.min(0, top - room.top)
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (by) this.view.scrollDOM.scrollBy({ top: by, behavior: calm ? 'auto' : 'smooth' })
  }

  private showTools() {
    this.view.dispatch({
      effects: showEditorTools.of({
        pos: this.span?.from ?? 0,
        above: false,
        strictSide: true,
        create: () => {
          const dom = document.createElement('div')
          dom.className = 'folio-edit-tools is-picture'
          renderNow(dom, createElement(PictureTools, { editor: this }))
          // The picture gets the room that the toolbar leaves.
          let seen = false
          const resized = new ResizeObserver(() => {
            this.fit()
            if (!seen && dom.offsetHeight) this.makeRoom()
            seen ||= dom.offsetHeight > 0
          })
          resized.observe(dom)
          return {
            dom,
            offset: { x: 0, y: GAP },
            resize: false,
            getCoords: () => this.place(dom),
            destroy: () => {
              resized.disconnect()
              unmount(dom)
            },
          }
        },
      }),
    })
  }
  private place(dom: HTMLElement) {
    const { view, stage, state } = this
    if (state.big) {
      dom.classList.remove('is-upward')
      return placeAtTop(view, dom)
    }
    // It stays where it is while the crop makes the picture narrower.
    const { top, height } = stage.getBoundingClientRect()
    const center = view.dom.getBoundingClientRect().left + this.center
    const picture = new DOMRect(center, top, 0, height)
    // Its rows also stay when a color is mixed. The place for that is above them if there is
    // no room below.
    const { offsetWidth, offsetHeight } = dom
    const shelf = this.shelf?.offsetHeight ?? 0
    const rows = placeBelow(view, { offsetWidth, offsetHeight: offsetHeight - shelf }, picture)
    const isUpward = placeBelow(view, dom, picture).bottom < rows.bottom
    dom.classList.toggle('is-upward', isUpward)
    return isUpward ? { ...rows, bottom: rows.bottom - shelf } : rows
  }
  readonly focus = () => leaveText(this.element)

  /* What is in view */

  // The crop needs all sides of the picture. After it, the part from before is there again.
  private get inView() {
    const { frame, seen, state } = this
    return seen && state.mode !== 'crop' ? inside(frame, seen) : allOf(frame.part)
  }
  private show() {
    const { board, frame, inView, stage } = this
    const part = windowOf(frame, inView)
    const scale = frame.scale * inView.zoom
    board.look(part, scale)
    stage.style.width = Math.round(part.width * scale) + 'px'
    stage.style.height = Math.round(part.height * scale) + 'px'
    this.pipette?.refresh()
    if (inView.zoom !== this.state.zoom) this.set({ zoom: inView.zoom })
  }
  private look(view: View) {
    this.stopZoom()
    this.seen = view
    this.show()
  }
  /** From the next fit on, all of the picture is in view. */
  private stopZoom() {
    cancelAnimationFrame(this.gliding)
    this.goal = this.seen = undefined
  }
  private glide(to: View) {
    if (isStill()) return this.look(to)
    const from = this.inView
    cancelAnimationFrame(this.gliding)
    this.goal = to
    const start = performance.now()
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / timing.duration)
      this.seen = t < 1 ? between(from, to, 1 - (1 - t) ** 3) : to
      this.show()
      if (t < 1) this.gliding = requestAnimationFrame(step)
      else this.goal = undefined
    }
    this.gliding = requestAnimationFrame(step)
  }
  private get canZoom() {
    return this.phase === 'open' && this.state.mode !== 'crop'
  }
  /** A place on the page, from the middle of the picture. */
  private fromMiddle({ clientX, clientY }: Place) {
    const { left, top, width, height } = this.stage.getBoundingClientRect()
    return { x: clientX - left - width / 2, y: clientY - top - height / 2 }
  }
  private readonly zoomBy = (factor: number, at: Place) => {
    if (!this.canZoom) return false
    const { frame, inView } = this
    this.look(zoomAt(frame, inView, inView.zoom * factor, this.fromMiddle(at)))
    return true
  }
  private readonly moveBy = (x: number, y: number) => {
    const { frame, inView } = this
    if (!this.canZoom || inView.zoom === 1) return false
    const scale = frame.scale * inView.zoom
    this.look(inside(frame, { ...inView, x: inView.x + x / scale, y: inView.y + y / scale }))
    return true
  }
  private readonly beginPinch = () => {
    if (!this.canZoom) return false
    this.board.stop()
    return true
  }
  /** Makes the picture larger or smaller by one step, around a place or the middle. */
  readonly zoomStep = (larger: boolean, at?: Place) => {
    if (!this.canZoom) return
    const from = this.goal ?? this.inView
    this.glide(zoomAt(this.frame, from, nextZoom(from.zoom, larger), at && this.fromMiddle(at)))
  }
  readonly showAll = () => this.canZoom && this.glide(allOf(this.frame.part))

  /** Moves the picture with the pointer. With the tool for that, a click zooms in. */
  readonly grab = (event: PointerEvent) => {
    if (event.button > 1 || !event.isPrimary || !this.canZoom) return
    event.preventDefault()
    const clicks = event.button === 0 && !this.state.holding
    const from = this.inView
    const scale = this.frame.scale * from.zoom
    let moves = false
    const { stage } = this
    stage.style.cursor = 'grabbing'
    pointerDrag(stage, event, {
      move: (x, y) => {
        moves ||= Math.hypot(x, y) > 3
        if (moves) this.look(inside(this.frame, { ...from, x: from.x - x / scale, y: from.y - y / scale }))
      },
      end: (done) => {
        stage.style.cursor = ''
        if (done && !moves && clicks) this.zoomStep(!event.altKey, event)
      },
    })
  }

  /* The tools */

  private get style() {
    const { mode, color, size, layout } = this.state
    return { mode, color, width: sizes[size][1] * unitOf(shownPart(this.picture.size, layout)) }
  }
  /** Takes another tool. The crop applies as soon as it isn't the one for that. */
  readonly choose = (mode: Mode) => {
    const { mode: current } = this.state
    // The zoom is only for a moment. Its key and its button also lead back.
    if (mode === 'zoom' && current === 'zoom') mode = this.former
    else if (mode === 'zoom') this.former = current
    this.board.endText()
    this.pick(false)
    if (!isForMarks(mode)) this.mix(false)
    this.set({
      mode,
      ...(pens.some((tool) => tool.mode === mode) && { pen: mode }),
      ...(shapes.some((tool) => tool.mode === mode) && { shape: mode }),
    })
    this.board.use(this.style)
    this.fit()
    if (mode === 'crop') this.makeRoom()
    repositionTooltips(this.view)
  }
  /** Changes how the next marks look, and those that are selected. */
  readonly paint = (change: { color?: string; size?: number }) => {
    this.set(change)
    this.board.use(this.style)
    const { color, size } = change
    this.board.restyle({ color, width: size === undefined ? undefined : this.style.width })
    if (color && !this.state.mixing) this.remember()
  }
  /** Shows a color while the hand still moves. Only the last one is a step to undo. */
  readonly tryColor = (color: string) => {
    this.set({ color })
    this.board.use(this.style)
    this.board.restyle({ color }, true)
  }
  /** Opens the place to mix a color, or closes it. */
  readonly mix = (mixing = !this.state.mixing) => {
    if (mixing === this.state.mixing) return
    // Before the next frame, so that the toolbar doesn't jump.
    repositionTooltips(this.view)
    if (mixing) {
      this.pick(false)
      return this.set({ mixing })
    }
    // What is typed there counts, and the keys go on working.
    if (this.shelf?.contains(document.activeElement)) this.goOn()
    this.set({ mixing })
    this.board.record()
    this.remember()
  }
  /** Takes a color from the picture with the next press on it, or no longer does. */
  readonly pick = (picking = !this.state.picking) => {
    if (picking === this.state.picking) return
    this.pipette?.destroy()
    this.pipette = undefined
    this.mix(false)
    this.set({ picking })
    if (!picking) return
    this.board.endText()
    this.pipette = new Pipette(this.stage, this.view.dom, this.board.painted, (color) => {
      this.pick(false)
      this.paint({ color })
    })
    this.focus()
  }
  // An own color is among the last ones as soon as it is in use.
  private remember() {
    const { color, last } = this.state
    if (!isOwn(color)) return
    keepColor(color)
    if (!last.includes(color)) this.set({ last: lastColors([color, ...last]) })
  }
  /** Goes on after something was typed in the toolbar. */
  readonly goOn = () => {
    if (!this.board.goOn()) this.focus()
  }

  // Whether both show the same part of the picture in the same way.
  private isSamePart(a: Layout, b: Layout) {
    const { size } = this.picture
    return a.turn === b.turn && a.mirror === b.mirror && sameBox(shownPart(size, a), shownPart(size, b))
  }
  /** Width to height of the crop, or nothing if it is free. */
  get ratio() {
    const ratio = ratios[this.state.ratio]
    const { width, height } = this.cropped
    return ratio && height > width ? 1 / ratio : ratio || undefined
  }
  /** The part that the frame shows. */
  get cropped(): Box {
    return this.state.draft ?? this.state.layout.crop ?? whole(this.board.area)
  }
  readonly setRatio = (ratio: Ratio) => {
    this.set({ ratio })
    if (this.ratio) this.board.crop({ crop: withRatio(this.cropped, this.ratio, this.board.area) })
  }
  readonly dragCrop = (draft: Box) => this.set({ draft })
  readonly keepCrop = () => {
    const { draft } = this.state
    this.set({ draft: undefined })
    if (draft) this.board.crop({ crop: draft })
  }

  /** Handles a key. The toolbar has the same ones. */
  press(event: Pick<KeyboardEvent, keyof KeyboardEvent>) {
    const { board } = this
    const { mode, mixing, picking, zoom } = this.state
    const mod = event.metaKey || event.ctrlKey
    const key = shortcutLetter(event)
    const plain = !mod && !event.altKey
    const isText = event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement
    const larger = key === '+' || key === '='
    if ((mod || (plain && !isText)) && (larger || key === '-' || key === '_' || key === '0')) {
      // The page itself would zoom with Ctrl or ⌘.
      if (key === '0') this.showAll()
      else this.zoomStep(larger)
      event.preventDefault()
      return event.stopPropagation()
    }
    if (isText) return
    const isButton = event.target instanceof HTMLButtonElement
    const tool = plain && tools.find((one) => one.key.toLowerCase() === key)
    // Space and Enter press the button that has the focus.
    if (event.key === 'Enter' && !isButton) this.leave()
    else if (event.key === ' ' && !isButton && this.canZoom) this.set({ holding: true })
    else if (event.key === 'Escape') {
      if (picking) this.pick(false)
      else if (mixing) this.mix(false)
      else if (mode === 'zoom') this.choose('zoom')
      else if (!board.deselect()) this.leave()
    } else if (mod && key === 'z') void (event.shiftKey ? board.redo() : board.undo())
    else if (mod && key === 'y') void board.redo()
    else if (event.key === 'Backspace' || event.key === 'Delete') board.remove()
    else if (tool) this.choose(tool.mode)
    else if (plain && key === 'i' && isForMarks(mode)) this.pick()
    else if (plain && zoom > 1 && arrows[event.key]) this.moveBy(...arrows[event.key])
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  /* Its end */

  /** Closes the picture and keeps the edits. */
  readonly leave = () => void leaveView(this.view)
  /** Closes it as it was before. */
  readonly drop = () => {
    this.keeps = false
    this.leave()
  }

  /** Follows the picture through a change of the note. */
  follow({ changes, docChanged, state }: ViewUpdate) {
    const { span } = this
    if (docChanged && span) {
      this.span = follow(span, changes) ?? null
      if (this.span) this.quote = state.sliceDoc(this.span.from, this.span.to)
    }
    if (this.phase === 'closed' || this.phase === 'coming') return
    const open = state.facet(openView)
    if (this.phase === 'open' && (!open || open.from !== this.span?.from)) void this.finish()
    // The block can have another element now.
    else if (!this.state.big) queueMicrotask(() => this.phase !== 'closed' && this.put())
  }

  /** The note is closed. What was drawn is saved without it. */
  leaveNote() {
    this.gone = true
    const { span, quote, view } = this
    this.before = span ? view.state.sliceDoc(0, span.from).split(quote).length : 0
    if (this.phase === 'open') void this.finish()
  }

  private async finish() {
    this.phase = 'saving'
    const { board, element, stage, keeps } = this
    this.pick(false)
    this.mix(false)
    const edits = board.finish()
    const { dirty, big, fits, mode } = this.state
    if (!keeps || !dirty) return this.destroy()
    element.inert = true
    // A picture that needs the page stays there until it is saved.
    const stays = big && !fits
    const leave = big && fits && !this.gone ? this.leavePage() : undefined
    // What is kept shows from now on, in the note if it has a place there.
    if (!this.gone) this.kept = this.widthInNote(edits)
    if (!stays || mode === 'crop') this.stopZoom()
    this.set({ mode: 'select', big: stays })
    board.use(this.style)
    if (!this.gone) this.put()
    leave?.(stage)
    try {
      await this.save(edits)
      this.destroy()
    } catch (error) {
      this.reopen(errorMessage(error))
    }
  }

  // Nothing that was drawn is lost when it can't be saved.
  private reopen(message: string) {
    const { view, span, element } = this
    if (this.gone || !span) {
      this.props().onError(message)
      return this.destroy()
    }
    element.inert = false
    this.phase = 'open'
    this.kept = undefined
    this.set({ message, failed: true })
    view.dispatch({ selection: { anchor: span.to }, effects: setView.of(span) })
    this.showTools()
    this.put()
  }

  private async save(edits: Edits) {
    const { assetURL, editNote, doc } = this.props()
    const saved = await this.store(edits)
    if (!this.gone) {
      const url = await assetURL(saved.id)
      await primePicture(url).catch(() => {})
      if (!this.gone) return this.relink(saved, edits)
    }
    const { quote, before } = this
    const next = this.linkTo(saved, edits)
    await editNote(doc.id, (text) => {
      const parts = text.split(quote)
      if (!before || before >= parts.length) throw this.moved(saved)
      return parts.slice(0, before).join(quote) + next + parts.slice(before).join(quote)
    })
  }

  /** Stores the edited copy. The next try takes the same one, unless something was drawn since. */
  private async store(edits: Edits) {
    if (isUnedited(edits)) return this.picture.base
    const drawn = JSON.stringify(edits)
    if (this.copy?.drawn !== drawn) {
      const { onUpload } = this.props()
      this.copy = { drawn, entry: await onUpload(await renderPicture(this.picture, edits)) }
    }
    return this.copy.entry
  }

  /** The Markdown of the picture as it is now, with a link to another file. */
  private linkTo(saved: Entry, edits: Edits) {
    const { doc, entries } = this.props()
    const target = imageTarget(this.quote, doc.path, entries, editablePicture)
    if (target?.entry.id !== this.entry.id) throw this.moved(saved)
    return this.scaledWidth(target.replace(saved.path), edits)
  }
  private readonly moved = ({ path }: Entry) =>
    new Error(`The picture moved while you were editing it. The new one is saved as ${path}.`)

  /** How much wider what is shown is than it was before. */
  private growth(edits: Edits) {
    const { size, edits: before } = this.picture
    return shownPart(size, edits.layout).width / shownPart(size, before.layout).width
  }
  // The Markdown can have the width of the picture, which was the one of the part before.
  private scaledWidth(markdown: string, edits: Edits) {
    return markdown.replace(/(\|\s*)(\d+)(\s*\]\])$/, (_, start, width, end) =>
      [start, Math.max(1, Math.round(width * this.growth(edits))), end].join(''),
    )
  }

  // A size that was chosen keeps its scale. Any other picture has the width in the Markdown or as
  // many pixels as the file, as far as there is room, so a part of a large one can be larger.
  private widthInNote(edits: Edits) {
    const { view, span, picture, scale } = this
    const part = shownPart(picture.size, edits.layout)
    const chosen = span && sizesFor.get(view)?.get(span.from, 'embed', span.to)
    const size = chosen && this.scaledSize(chosen, edits)
    if (size?.fullWidth) return scale * shownPart(picture.size, picture.edits.layout).width
    if (size?.width) return size.width
    if (size?.height) return (size.height * part.width) / part.height
    const room = this.slot?.closest('.fr-widget')?.clientWidth
    if (!room) return scale * part.width
    const written = Number(/\|\s*(\d+)\s*\]\]$/.exec(this.scaledWidth(this.quote, edits))?.[1])
    return Math.min(written || (edits.layout.width ?? part.width), room)
  }

  // Points the link at the new file. One undo brings the old one back.
  private async relink(saved: Entry, edits: Edits) {
    const { view, span } = this
    if (!span) throw this.moved(saved)
    const next = this.linkTo(saved, edits)
    const { from, to } = span
    const size = this.scaledSize(sizesFor.get(view)?.get(from, 'embed', to), edits)
    this.span = null
    view.dispatch({
      changes: { from, to, insert: next },
      effects: size ? resizeBlock.of({ from, to: from + next.length, kind: 'embed', size }) : [],
      annotations: isolateHistory.of('full'),
      userEvent: 'input.draw',
    })
    this.span = { from, to: from + next.length }
    // The editor stays until the note shows the new picture.
    this.put()
    for (let waited = 0; waited < 1500; waited += 20) {
      const image = this.shown
      if (image?.complete && !image.matches('.fr-loading')) return image.decode().catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  // A block that was resized keeps its scale, also when the picture has another shape now.
  private scaledSize(size: BlockSize | undefined, edits: Edits): BlockSize | undefined {
    if (!size?.width || size.fullWidth) return size
    const part = shownPart(this.picture.size, edits.layout)
    const most = Math.min(maximum, (maximum * part.width) / part.height)
    const width = Math.round(Math.min(most, Math.max(24, size.width * this.growth(edits))))
    return { ...size, width, height: Math.round((width * part.height) / part.width) }
  }

  destroy() {
    const { element, layer, picture } = this
    if (this.phase === 'closed') return
    const leave = this.state.big && !this.gone ? this.leavePage() : undefined
    this.phase = 'closed'
    this.stopZoom()
    this.closing.abort()
    this.closed(this)
    this.board.destroy()
    element.remove()
    leave?.(this.shown)
    unmount(layer)
    URL.revokeObjectURL(picture.url)
  }
}
