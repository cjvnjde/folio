import type { Text } from '@codemirror/state'
import { WidgetType, type EditorView } from '@codemirror/view'
import { clickBeside, placeCaret } from './blockCaret'
import { settle, type BlockElement } from './blockElement'
import { drawOn, offerMenu } from './blockMenu'
import { passage } from './buffer'
import type { Picture } from './gallery'
import { liveData } from './liveData'
import { Lookups } from './lookups'
import { dragPictures } from './mediaDrag'
import { showPicture } from './reel'
import { renderBlock, type Block } from './render'
import { resizable, type PreviewSizes } from './resize'
import { revealBlock } from './reveal'
import { tableEditor } from './table'
import { updatingTable } from './tableGrid'
import type { EditorProps } from './types'

const cleanup = new WeakMap<HTMLElement, () => void>()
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

export class Rendered extends WidgetType {
  // Set by the widget that is drawn, and shared with every later one like it.
  private lookups?: Lookups
  constructor(
    readonly kind: Block,
    readonly source: string,
    readonly block: boolean,
    readonly props: EditorProps,
    readonly sizes: PreviewSizes,
    readonly from: number,
    readonly length: number,
    readonly editing: boolean,
    readonly selected: number | null,
    readonly target?: string,
    // Leading indentation the replacement covers before the Markdown source.
    readonly lead = 0,
    // The list column that indents media placed inside a list item.
    readonly indent = 0,
    // A collapsed selection right before or after this block.
    readonly caret: 'start' | 'end' | null = null,
    // How far the frames of collapsible blocks around it move it in.
    readonly inset = 0,
    // The pictures of a gallery, by their place in its source.
    readonly pictures: Picture[] = [],
  ) {
    super()
  }
  get estimatedHeight() {
    if (!this.block) return -1
    const saved = this.sizes.get(this.from, this.kind)
    return saved?.height || this.sizes.measure(this.source) || (this.kind === 'mermaid' ? 432 : -1)
  }
  eq(other: Rendered) {
    return this.selected === other.selected && this.caret === other.caret && this.samePreview(other)
  }
  private samePreview(other: Rendered) {
    if (
      other.kind !== this.kind ||
      other.source !== this.source ||
      other.target !== this.target ||
      other.block !== this.block ||
      other.editing !== this.editing ||
      other.props.revealMarkup !== this.props.revealMarkup ||
      other.length !== this.length ||
      other.lead !== this.lead ||
      other.indent !== this.indent ||
      other.inset !== this.inset
    )
      return false
    if (this.kind === 'view')
      return this.props.entries === other.props.entries && this.props.doc.path === other.props.doc.path
    if (this.kind === 'mermaid') return this.props.dark === other.props.dark
    if (!/^(?:embed|gallery|html|table)$/.test(this.kind)) return true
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
  private markSelection(host: HTMLElement) {
    host.classList.toggle('fr-selected', this.selected !== null)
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
  updateDOM(host: HTMLElement, _view: EditorView, previous: Rendered) {
    if (this.samePreview(previous)) this.markSelection(host)
    else if (this.kind !== 'table' || this.editing || !updatingTable(host, this.source)) return false
    shown.set(host, this)
    return true
  }
  sourceEdge(doc: Text, from: number, down: boolean) {
    const to = from + this.length
    if (this.kind === 'inlineMath') return to - 1
    if (
      this.kind === 'mermaid' ||
      this.kind === 'interactive' ||
      this.kind === 'view' ||
      this.kind === 'math'
    ) {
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
    const edit = () => this.toggleSource(view, span().from)
    const comment: EditorProps['onMediaComment'] = (range, create) =>
      keepInPlace(host, view, () => props.onMediaComment(range, create))
    const { frame, stop } = renderBlock(
      host,
      kind,
      source,
      props,
      edit,
      editing,
      (action, part) => {
        const { from, to } = span()
        const anchor = part ? from + part.from : from,
          head = part ? from + part.to : to
        if (action === 'select') {
          view.dispatch({ selection: { anchor, head }, userEvent: 'media' })
          settle(view)
        } else if (action === 'draw') drawOn(view, passage(view.state, anchor, head))
        else comment(passage(view.state, anchor, head), false)
      },
      (signal) => view.plugin(liveData)?.connect(signal, kind === 'interactive' ? this.target : undefined),
      {
        pictures: this.pictures,
        // An edit draws the gallery again, where it was scrolled to.
        left: sizes.scrolled.get(this.from) ?? 0,
        scrolled: (left) => {
          sizes.scrolled.set(span().from, left)
          placeCaret(host)
        },
      },
      (this.lookups = new Lookups()),
    )
    const ends = [this.watchHeight(host, view)]
    if (kind !== 'table' && kind !== 'view' && kind !== 'gallery') {
      const resize = resizable(frame, sizes.get(this.from, kind), (size) => {
        const { from, to } = span()
        sizes.set(from, to, kind, size)
      })
      ends.push(sizes.listen(() => resize(sizes.get(span().from, kind))))
    }
    if (!editing) {
      if (kind === 'table') ends.push(tableEditor(frame, view, () => span().from, source, comment))
      offerMenu(element, { edit, comment })
      clickBeside(element)
      // A picture on a line of its own or in a gallery can be dragged elsewhere.
      if (this.block && (kind === 'embed' || kind === 'gallery')) dragPictures(element)
    }
    ends.push(stop)
    cleanup.set(host, () => ends.forEach((end) => end()))
    return host
  }
  private createHost() {
    const { block, kind, indent, inset } = this
    const host = document.createElement(block ? 'div' : 'span')
    host.contentEditable = 'false'
    host.className = block ? 'folio-rendered' : 'folio-inline-rendered'
    if (indent) {
      host.classList.add('folio-list-media')
      host.style.setProperty('--li-pad', indent * 0.75 + 'em')
    }
    if (inset) {
      host.classList.add('folio-inset')
      host.style.setProperty('--inset', inset + 'px')
    }
    // CodeMirror measures recycled widgets before the renderer's first
    // microtask. Reserve the previous height until the actual media arrives.
    const height = block && this.sizes.measure(this.source)
    if (height)
      host.style.setProperty(kind === 'mermaid' ? '--diagram-height' : '--preview-height', height + 'px')
    this.markSelection(host)
    return host
  }
  // Remembers how high the block is once it is drawn.
  private watchHeight(host: HTMLElement, view: EditorView) {
    const { block, kind, source, sizes } = this
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const sized = host.querySelector('.fr-sized:not(.fr-auto-height)')
      if (block && !sized && contentRect.height > 40 && source.length < 32000) {
        const diagram = host.querySelector<HTMLElement>('.fr-diagram')
        if (kind !== 'mermaid' || diagram) sizes.measure(source, diagram?.offsetHeight ?? contentRect.height)
      }
      placeCaret(host)
      view.requestMeasure()
    })
    observer.observe(host)
    return () => observer.disconnect()
  }
  // Shows the Markdown of the block at `from`, or the block instead of its Markdown.
  private toggleSource(view: EditorView, from: number) {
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
  destroy(host: HTMLElement) {
    cleanup.get(host)?.()
    cleanup.delete(host)
  }
}
