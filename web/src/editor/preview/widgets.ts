import type { Text } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import { clickBeside, placeCaret } from './blockCaret'
import { settle, type BlockElement } from '../render/blockElement'
import { deleteBlock, offerMenu, showLink } from '../render/blockMenu'
import { passage } from '../text/buffer'
import { isPicture, type Embedded, type Picture } from '../media/gallery'
import { audioPath, linkedFile } from '../../vault/fileTypes'
import { commitLayout, widthStops } from '../render/layout'
import { liveData } from '../charts/liveData'
import { editView, keepSettings, takeKeys } from '../render/openView'
import { Lookups } from '../render/lookups'
import { dragPictures } from '../selection/mediaDrag'
import { followTaken } from '../selection/selectionTint'
import { hasEditor } from '../diagrams/diagramKind'
import { editPicture } from '../drawing/editPicture'
import { editEquation, type Point } from '../equations/equationWidget'
import {
  editDiagram,
  expandDiagram,
  isDrawn,
  leaveDiagram,
  opensCanvas,
  releaseDiagram,
  showDiagram,
  type Opening,
} from '../diagrams/openDiagram'
import { showPicture } from '../media/reel'
import { renderBlock, type Block } from '../render/render'
import { guessHeight } from '../render/guessHeight'
import { hasShape, heightOf, resizable } from '../render/resizable'
import { GROWN, isGrowing } from '../render/waiting'
import type { PreviewSizes } from '../parts/resize'
import { revealBlock } from '../text/reveal'
import { tableEditor } from '../tables/table'
import { historyCommand, updatingTable } from '../tables/tableGrid'
import type { EditorProps } from '../types'
import type { OtherNotes } from '../views/views'
import type { Alignment } from '../text/alignment'
import type { Span } from '../text/textChanges'

const cleanup = new WeakMap<HTMLElement, () => void>()
// Draws other settings of a view or a chart, or another diagram, in the element that it has.
const redraws = new WeakMap<HTMLElement, (source: string, props: EditorProps) => Promise<void>>()
// Where the blocks that open on a canvas are drawn.
const bodies = new WeakMap<HTMLElement, HTMLElement>()
// The latest description of the block that an element shows.
const shown = new WeakMap<HTMLElement, Rendered>()

// Opening the margin for a comment can wrap everything above the block anew.
// This holds the block at its place on the screen meanwhile.
function keepInPlace(host: HTMLElement, view: EditorView, change: () => void) {
  const { top } = host.getBoundingClientRect()
  change()
  const pin = () => {
    if (!host.isConnected) return
    const dy = host.getBoundingClientRect().top - top
    if (Math.abs(dy) >= 1) view.scrollDOM.scrollTop += dy
  }
  // Once for the margin, and once for the blocks that are measured after it.
  requestAnimationFrame(() => {
    pin()
    requestAnimationFrame(pin)
  })
}

interface Description {
  kind: Block
  source: string
  /** Whether it has lines of its own, instead of being part of the text. */
  block: boolean
  props: EditorProps
  sizes: PreviewSizes
  others: OtherNotes
  /** Where its Markdown begins in the note, and how long it is. */
  from: number
  length: number
  /** Whether it is shown below its Markdown, which is being edited. */
  editing: boolean
  /** Whether it is a dynamic view or a chart with its toolbar open, or a diagram being edited. */
  open: boolean
  /** Where the selection begins in it, if it is selected. */
  selected: number | null
  /** The path of a picture, or the table that a chart reads. */
  target?: string
  /** Leading indentation the replacement covers before the Markdown source. */
  lead: number
  /** The list column that indents media placed inside a list item. */
  indent: number
  /** A collapsed selection right before or after this block. */
  caret: 'start' | 'end' | null
  /** How far the frames of collapsible blocks around it move it in. */
  inset: number
  /** Alignment from an enclosing <div align="center|right"> wrapper. */
  align?: Alignment
  /** The pictures of a gallery, by their place in its source. */
  pictures: Picture[]
  /** The file that an embed shows. */
  shows?: Embedded
}

/** Whether it is a recording, which is a small player in a line of text. */
export const isAudioEmbed = ({ kind, target = '' }: Pick<Rendered, 'kind' | 'target'>) =>
  kind === 'embed' && audioPath.test(linkedFile(target))

/** A block of the note as it looks, in place of its Markdown. */
export class Rendered extends WidgetType {
  readonly kind: Block
  readonly source: string
  readonly block: boolean
  readonly props: EditorProps
  readonly sizes: PreviewSizes
  readonly others: OtherNotes
  readonly from: number
  readonly length: number
  readonly editing: boolean
  readonly open: boolean
  readonly selected: number | null
  readonly target?: string
  readonly lead: number
  readonly indent: number
  readonly caret: 'start' | 'end' | null
  readonly inset: number
  readonly align?: Alignment
  readonly pictures: Picture[]
  readonly shows?: Embedded
  // Set by the widget that is drawn, and shared with every later one like it.
  private lookups?: Lookups

  constructor(description: Description) {
    super()
    this.kind = description.kind
    this.source = description.source
    this.block = description.block
    this.props = description.props
    this.sizes = description.sizes
    this.others = description.others
    this.from = description.from
    this.length = description.length
    this.editing = description.editing
    this.open = description.open
    this.selected = description.selected
    this.target = description.target
    this.lead = description.lead
    this.indent = description.indent
    this.caret = description.caret
    this.inset = description.inset
    this.align = description.align
    this.pictures = description.pictures
    this.shows = description.shows
  }
  // How high it was the last time, or about how high such a block is.
  private get usualHeight() {
    return this.sizes.measure(this.source) || guessHeight(this)
  }
  override get estimatedHeight() {
    const { block, kind, from, length, sizes } = this
    if (!block) return -1
    // What a row of pictures or a board has is not the height of the whole block.
    const saved = kind === 'gallery' || kind === 'view' ? undefined : sizes.get(from, kind, from + length)
    return heightOf(saved, hasShape(this)) || this.usualHeight || -1
  }
  override eq(other: Rendered) {
    return (
      this.selected === other.selected &&
      this.caret === other.caret &&
      this.open === other.open &&
      this.align === other.align &&
      this.samePreview(other)
    )
  }
  // A dynamic view and a chart have settings in YAML, and a toolbar for them.
  private get hasSettings() {
    return this.kind === 'view' || this.kind === 'chart'
  }
  // Whether both have their place in the note in common.
  private sameFrame(other: Rendered) {
    return (
      other.kind === this.kind &&
      other.block === this.block &&
      other.editing === this.editing &&
      other.props.revealMarkup === this.props.revealMarkup &&
      other.lead === this.lead &&
      other.indent === this.indent &&
      other.inset === this.inset
    )
  }
  /** Whether it shows the text of a note, or will once it is drawn. */
  get showsNote() {
    const { kind, source, target = '', lookups } = this
    if (lookups?.complete) return lookups.notes
    if (kind === 'embed') return !isPicture(target)
    return (kind === 'table' || kind === 'html') && /!\[|<img/i.test(source)
  }
  private sameSource(other: Rendered) {
    return (
      this.sameFrame(other) &&
      other.source === this.source &&
      other.target === this.target &&
      other.length === this.length
    )
  }
  private samePreview(other: Rendered) {
    if (!this.sameSource(other)) return false
    if (this.kind === 'view')
      return this.props.entries === other.props.entries && this.props.doc.path === other.props.doc.path
    if (this.kind === 'mermaid') return this.props.dark === other.props.dark
    if (!/^(?:embed|gallery|html|inlineHtml|table)$/.test(this.kind)) return true
    if (this.props.doc.path !== other.props.doc.path) return false
    // Both describe the one element that stays.
    const lookups = (this.lookups ??= other.lookups)
    other.lookups ??= lookups
    const recolored = this.props.dark !== other.props.dark
    if (this.props.entries === other.props.entries && !recolored) return true
    // CodeMirror compares in both directions, so either one can be the new one.
    return (
      !!lookups?.current(this.props.entries) &&
      lookups.current(other.props.entries) &&
      !(recolored && lookups.notes)
    )
  }
  // Whether only files changed that the block keeps up with itself, such as a table that is
  // being edited in it.
  private keepsUp(previous: Rendered) {
    const { props, lookups } = this
    return (
      this.sameSource(previous) &&
      props.doc.path === previous.props.doc.path &&
      !!lookups &&
      !(lookups.notes && props.dark !== previous.props.dark) &&
      lookups.followedTo(props.entries)
    )
  }
  private markSelection(host: HTMLElement) {
    host.classList.toggle('fr-selected', this.selected !== null)
    host.classList.toggle('folio-view-open', this.open)
    host.classList.toggle('folio-align-center', this.align === 'center')
    host.classList.toggle('folio-align-right', this.align === 'right')
    host.classList.toggle('fr-caret-start', this.caret === 'start')
    host.classList.toggle('fr-caret-end', this.caret === 'end')
    placeCaret(host)
    if (this.kind === 'html' || this.kind === 'gallery') {
      host.dataset.selectedOffset = String(this.selected)
      for (const slot of host.querySelectorAll<HTMLElement>('[data-image-offset]')) {
        const current = Number(slot.dataset.imageOffset) === this.selected
        slot.classList.toggle('fr-current-picture', current)
        if (current) showPicture(slot)
      }
    }
  }
  override updateDOM(host: HTMLElement, view: EditorView, previous: Rendered) {
    if (this.kind === 'mermaid' && (this.open || previous.open) && this.sameFrame(previous)) {
      this.markSelection(host)
      if (this.open) this.showCanvas(host, view)
      else void leaveDiagram(view, () => redraws.get(host)!(this.source, this.props))
    } else if (this.samePreview(previous) || this.keepsUp(previous)) this.markSelection(host)
    else if (this.hasSettings && this.sameFrame(previous)) {
      this.markSelection(host)
      void redraws.get(host)!(this.source, this.props)
    } else if (this.kind !== 'table' || this.editing || !updatingTable(host, this.source)) return false
    shown.set(host, this)
    return true
  }
  sourceEdge(doc: Text, from: number, down: boolean) {
    const to = from + this.length
    if (this.kind === 'mermaid' || this.kind === 'interactive' || this.hasSettings || this.kind === 'math') {
      const first = doc.lineAt(from).to + 1,
        last = doc.lineAt(to).from - 1
      if (first <= last) return down ? first : last
    }
    return down ? from : to
  }
  toDOM(view: EditorView) {
    const host = this.createHost()
    shown.set(host, this)
    const { kind, source, props, sizes, editing } = this
    const element: BlockElement = {
      host,
      view,
      kind,
      source,
      block: this.block,
      target: this.target,
      pictures: this.pictures,
      revealMarkup: props.revealMarkup,
      span: () => {
        // The text of a table can change while its element stays.
        const { length } = shown.get(host)!
        const from = view.posAtDOM(host) + this.lead - (editing ? length : 0)
        return { from, to: from + length }
      },
    }
    const { span } = element
    const isFormula = kind === 'math' || kind === 'inlineMath'
    const edit = (point?: Point) =>
      isFormula ? editEquation(view, span(), point) : shown.get(host)!.toggleSource(view, span().from)
    const isCanvas = kind === 'mermaid' && this.block && !props.source && hasEditor(source)
    const openTools = isCanvas
      ? (next?: Opening) => editDiagram(view, span(), next)
      : this.hasSettings
        ? () => editView(view, span())
        : undefined
    const comment: EditorProps['onMediaComment'] = (range, create) =>
      keepInPlace(host, view, () => props.onMediaComment(range, create))
    const draw = (picture: Span) => void editPicture(view, picture)
    const { frame, body, redraw, stop } = renderBlock(host, {
      kind,
      source,
      props,
      edit,
      editing,
      openTools: this.hasSettings ? openTools : undefined,
      isOpen: isCanvas ? () => shown.get(host)!.open && isDrawn(view) : undefined,
      expand: isCanvas
        ? () => {
            const { source, props } = shown.get(host)!
            return expandDiagram(view, span, source, props.dark)
          }
        : undefined,
      others: this.others,
      keep: (settings, chosen) => keepSettings(view, span(), settings, chosen),
      interact: (action, part) => {
        const { from, to } = span()
        const anchor = part ? from + part.from : from,
          head = part ? from + part.to : to
        if (action === 'select') {
          view.dispatch({ selection: { anchor, head }, userEvent: 'media' })
          settle(view)
        } else if (action === 'remove') deleteBlock(view, { from: anchor, to: head })
        else if (action === 'link') showLink(view, { from: anchor, to: head })
        else if (action === 'draw') draw({ from: anchor, to: head })
        else comment(passage(view.state, anchor, head), false)
      },
      connect: (signal) =>
        view.plugin(liveData)?.connect(signal, kind === 'interactive' ? this.target : undefined),
      follow: (table, changed, signal) =>
        view.plugin(liveData)?.follow(() => ({ from: view.posAtDOM(host), table: table() }), changed, signal),
      strip: {
        pictures: this.pictures,
        // An edit draws the gallery again, where it was scrolled to.
        left: sizes.scrolled.get(this.from) ?? 0,
        scrolled: (left) => {
          sizes.scrolled.set(span().from, left)
          placeCaret(host)
        },
      },
      shows: this.shows,
      inline: !this.block,
      lookups: (this.lookups = new Lookups()),
    })
    redraws.set(host, redraw)
    // Until its file is there, a block keeps the height it had, and only the frame grows.
    const grown = new ResizeObserver(() => followTaken(view))
    grown.observe(frame)
    const ends = [this.watchHeight(host, view), () => grown.disconnect()]
    if (kind === 'mermaid') {
      bodies.set(host, body)
      if (isCanvas) opensCanvas(body, openTools!, source, props.dark)
      if (this.open) this.showCanvas(host, view)
      ends.push(() => releaseDiagram(view, host))
    }
    if (kind !== 'table' && kind !== 'inlineHtml' && (this.block || !isAudioEmbed(this))) {
      const saved = ({ from, to } = span()) => sizes.get(from, kind, to)
      const resize = resizable(frame, {
        kind,
        shaped: hasShape(this),
        size: saved({ from: this.from, to: this.from + this.length }),
        stops: () => widthStops(view, frame, span()),
        save(size, held) {
          const changed = commitLayout(view, [{ ...span(), kind, size }], held)
          if (changed && !frame.querySelector('.fr-grip:focus')) takeKeys(view)
        },
      })
      ends.push(sizes.listen(() => resize(saved())))
    }
    if (!editing) {
      if (kind === 'table') ends.push(tableEditor(frame, view, () => span().from, source, comment))
      offerMenu(element, { edit, comment, draw, openTools: openTools && (() => openTools()) })
      if (kind !== 'inlineHtml') clickBeside(element)
      if (kind === 'embed' || kind === 'gallery') dragPictures(element)
    }
    ends.push(stop)
    cleanup.set(host, () => ends.forEach((end) => end()))
    return host
  }
  private createHost() {
    const { block, kind, editing, indent, inset } = this
    const host = document.createElement(block ? 'div' : 'span')
    host.contentEditable = 'false'
    host.className = block ? 'folio-rendered' : 'folio-inline-rendered'
    if (!block && !editing && kind !== 'inlineMath') {
      if (hasShape(this)) host.classList.add('folio-picture-in-text')
      else if (isAudioEmbed(this)) host.classList.add('folio-audio-in-text')
      else if (kind === 'embed' || kind === 'gallery') host.classList.add('folio-row-in-text')
    }
    if (indent) {
      host.classList.add('folio-list-media')
      host.style.setProperty('--li-pad', indent * 0.75 + 'em')
    }
    if (inset) {
      host.classList.add('folio-inset')
      host.style.setProperty('--inset', inset + 'px')
    }
    // CodeMirror measures recycled widgets before the renderer's first
    // microtask. Reserve the previous height until the actual media arrives. A picture has
    // its own size from the start.
    const isDiagram = kind === 'mermaid'
    const height = block && (isDiagram || !hasShape(this)) && this.usualHeight
    // The height of a diagram is without the space above and below it.
    if (height)
      host.style.setProperty('--preview-height', isDiagram ? `calc(${height}px + 0.9em)` : `${height}px`)
    this.markSelection(host)
    return host
  }
  private showCanvas(host: HTMLElement, view: EditorView) {
    const { source, props, sizes } = this
    showDiagram(view, { host, body: bodies.get(host)!, source, props, sizes })
  }
  // Remembers how high the block is once it is drawn.
  private watchHeight(host: HTMLElement, view: EditorView) {
    const { block, kind, sizes } = this
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const { source } = shown.get(host)!
      const sized = host.querySelector('.fr-sized:not(.fr-auto-height)')
      // A place that is only kept free, or on its way to its height, says nothing.
      const passing = parseFloat(getComputedStyle(host).minHeight) > 0 || isGrowing(host.firstElementChild!)
      if (block && !sized && !passing && contentRect.height && source.length < 32000) {
        // An embedded note can have diagrams too.
        const diagram = kind === 'mermaid' && host.querySelector<HTMLElement>('.fr-diagram')
        if (diagram !== null) sizes.measure(source, diagram ? diagram.offsetHeight : contentRect.height)
      }
      placeCaret(host)
      view.requestMeasure()
    })
    observer.observe(host)
    host.addEventListener(GROWN, () => {
      // Starting again reports the height that it has now.
      observer.unobserve(host)
      observer.observe(host)
    })
    return () => observer.disconnect()
  }
  // Shows the Markdown of the block at `from`, or the block instead of its Markdown.
  toggleSource(view: EditorView, from: number) {
    const scroll = view.scrollSnapshot()
    if (this.editing) {
      view.contentDOM.blur()
      view.dispatch({ selection: { anchor: from }, effects: [revealBlock.of(null), scroll] })
    } else {
      const anchor = this.sourceEdge(view.state.doc, from, true)
      view.dispatch({ selection: { anchor }, effects: [revealBlock.of(anchor), scroll] })
      view.focus()
    }
  }
  // Keys in a block are its own, but undo also works while a handle has the focus. A press on
  // an element in the text is one on the text, so that a selection can start there.
  override ignoreEvent(event: Event) {
    const target = event.target instanceof Element ? event.target : null
    if (this.kind === 'inlineHtml' && event.type === 'mousedown') return !!target?.closest('a, button')
    return !(target?.matches('.fr-grip') && event instanceof KeyboardEvent && historyCommand(event))
  }
  override destroy(host: HTMLElement) {
    cleanup.get(host)?.()
    cleanup.delete(host)
  }
}

/** Whether any block of the open note shows the text of a note, which can be the open one. */
export function showsNotes(view: EditorView) {
  for (const drawn of view.state.facet(EditorView.decorations)) {
    if (typeof drawn === 'function') continue
    for (const at = drawn.iter(); at.value; at.next()) {
      const { widget } = at.value.spec
      if (widget instanceof Rendered && widget.showsNote) return true
    }
  }
  return false
}
