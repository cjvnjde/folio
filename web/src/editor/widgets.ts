import { isolateHistory } from '@codemirror/commands'
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Text } from '@codemirror/state'
import { EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import type { EditorProps } from './types'
import type { SourceRange } from '../markdown/passages'
import { liveData } from './liveData'
import { passage } from './buffer'
import { isPicture, type Picture, type Span } from './gallery'
import { htmlImages } from '../markdown/htmlImages'
import { icon, type IconName } from './icons'
import { showPicture } from './reel'
import { renderBlock, resolve } from './render'
import { resizable, type PreviewSizes } from './resize'
import { revealBlock } from './reveal'
import { dragMedia, removePicture } from './mediaDrag'
import { tableEditor, updatingTable } from './table'
import { keys } from '../ui/shortcuts'
import { sameContent } from '../sync/model'
import { keyboardClosed } from '../ui/typing'

function edit(view: EditorView, host: HTMLElement) {
  const anchor = view.posAtDOM(host)
  view.dispatch({ selection: { anchor }, scrollIntoView: true })
  view.focus()
}
// Selecting a picture isn't writing yet, so a phone keeps its keyboard closed.
function settle(view: EditorView) {
  if (keyboardClosed()) view.contentDOM.blur()
  else view.focus()
}

export interface BlockMenu {
  range: SourceRange
  comment: () => void
  // Set when the picture under the pointer can be drawn on.
  draw?: () => void
  edit: () => void
  block: SourceRange
  // Set when the block has a size to choose.
  resizes: boolean
  // The picture under the pointer, unless it is a video.
  image?: HTMLImageElement
  // Set when the pointer is on a picture.
  remove?: () => void
  // Whether that picture is a video.
  video: boolean
}
// CodeMirror can reuse DOM for an equivalent widget description.
export const blockMenus = new WeakMap<HTMLElement, (target: Element) => BlockMenu>()
const cleanup = new WeakMap<HTMLElement, () => void>()
// The latest description of the block that an element shows.
const shown = new WeakMap<HTMLElement, Rendered>()
// The editor component owns the drawing dialog. Raw offsets, like comments.
export const drawEvent = 'folio-draw'
function drawOn(view: EditorView, range: SourceRange) {
  view.dom.dispatchEvent(new CustomEvent<SourceRange>(drawEvent, { bubbles: true, detail: range }))
}
// The drawn content that a caret or a click is beside. It can be narrower than
// the block, such as a small picture, a table or a centered formula.
function drawn(host: HTMLElement) {
  for (const part of ['.fr-picture', '.fr-grid', '.katex-base', '.fr-body']) {
    const boxes = [...host.querySelectorAll(part)].map((element) => element.getBoundingClientRect())
    if (!boxes.length) continue
    // A gallery can hold more than it shows.
    const strip = host.querySelector('.fr-strip')?.getBoundingClientRect()
    const left = Math.max(strip?.left ?? -Infinity, Math.min(...boxes.map((box) => box.left))),
      top = Math.min(...boxes.map((box) => box.top))
    return new DOMRect(
      left,
      top,
      Math.min(strip?.right ?? Infinity, Math.max(...boxes.map((box) => box.right))) - left,
      Math.max(...boxes.map((box) => box.bottom)) - top,
    )
  }
  return host.getBoundingClientRect()
}
function placeCaret(host: HTMLElement) {
  const end = host.classList.contains('fr-caret-end')
  if (!end && !host.classList.contains('fr-caret-start')) return
  const box = drawn(host)
  const { left, width } = host.getBoundingClientRect()
  const x = (end ? box.right + 3 : box.left - 5) - left
  // A gallery can reach the edge of the page.
  const inside = host.querySelector('.fr-strip') ? Math.min(Math.max(x, 2), width - 4) : x
  host.style.setProperty('--fr-caret', `${inside}px`)
}
const controls =
  'button, a, summary, input, select, textarea, audio, video, iframe, canvas, .fr-picture, .fr-grid'

// A press in the page margin counts as one at the near edge of its row. The
// browser drops the focus there, or picks a line above or below a block.
export const marginClicks = ViewPlugin.define((view) => {
  const { scrollDOM } = view
  const press = (event: MouseEvent) => {
    const { clientX: x, clientY: y, target } = event
    if (target !== scrollDOM || x - scrollDOM.getBoundingClientRect().left >= scrollDOM.clientWidth) return
    const row = [...view.contentDOM.children].find((element) => {
      const box = element.getBoundingClientRect()
      return y >= box.top && y < box.bottom
    })
    if (!row || event.button !== 0) return
    event.preventDefault()
    const copy = (clientX: number) =>
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        view: window,
        detail: event.detail,
        shiftKey: event.shiftKey,
        clientX,
        clientY: y,
      })
    if (row.matches('.folio-rendered')) return void row.dispatchEvent(copy(x))
    const { left, right } = view.contentDOM.getBoundingClientRect()
    view.contentDOM.dispatchEvent(copy(Math.min(Math.max(x, left + 1), right - 1)))
  }
  scrollDOM.addEventListener('mousedown', press)
  return { destroy: () => scrollDOM.removeEventListener('mousedown', press) }
})

export class Rendered extends WidgetType {
  constructor(
    readonly kind: Parameters<typeof renderBlock>[1],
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
    if (this.props.entries === other.props.entries && this.props.dark === other.props.dark) return true
    if (this.kind === 'gallery')
      return this.pictures.every(({ target, wiki }) => this.sameAsset(other, target, wiki))
    if (!this.target) {
      if (this.kind === 'table') return !/!\[|<img\b/i.test(this.source)
      if (this.kind !== 'html' || !/<img\b/i.test(this.source)) return this.kind === 'html'
      const images = htmlImages(this.source)
      return (
        images.length === this.source.match(/<img\b/gi)?.length &&
        images.every(({ src }) => this.sameAsset(other, src, false))
      )
    }
    return this.sameAsset(other, this.target, this.source.startsWith('![['))
  }
  // The Markdown of the picture under the pointer in a block at `pos`.
  pictureAt(state: EditorState, host: HTMLElement, target: Element, pos: number): Span | null {
    const end = pos + this.length
    if (this.kind === 'embed') return isPicture(this.target ?? '') ? { from: pos, to: end } : null
    const { imageOffset, imageLength } = target.closest<HTMLElement>('[data-image-offset]')?.dataset ?? {}
    if (imageOffset) return { from: pos + +imageOffset, to: pos + +imageOffset + +imageLength! }
    if (this.kind !== 'table') return null
    // The cells show their embeds in the order they are written.
    const slot = target.closest('[data-picture]')
    const slots = [...host.querySelectorAll('.fr-embed')].filter(
      (one) => !one.parentElement!.closest('.fr-embed'),
    )
    const spans: Span[] = []
    syntaxTree(state).iterate({
      from: pos,
      to: end,
      enter({ name, from, to }) {
        if (name !== 'Image' && name !== 'WikiEmbed') return
        spans.push({ from, to })
        return false
      },
    })
    return (slot && spans.length === slots.length && spans[slots.indexOf(slot)]) || null
  }
  private sameAsset(other: Rendered, target: string, wiki: boolean) {
    if (/^https?:\/\//i.test(target)) return true
    // A save or sync of another note doesn't invalidate an unchanged asset.
    const a = resolve(target, wiki, this.props.doc.path, this.props.entries)
    const b = resolve(target, wiki, other.props.doc.path, other.props.entries)
    return (
      a.length === 1 &&
      b.length === 1 &&
      a[0].kind === 'asset' &&
      a[0].id === b[0].id &&
      a[0].path === b[0].path &&
      sameContent(a[0], b[0])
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
    const host = document.createElement(this.block ? 'div' : 'span')
    host.contentEditable = 'false'
    host.className = this.block ? 'folio-rendered' : 'folio-inline-rendered'
    if (this.indent) {
      host.classList.add('folio-list-media')
      host.style.setProperty('--li-pad', this.indent * 0.75 + 'em')
    }
    if (this.inset) {
      host.classList.add('folio-inset')
      host.style.setProperty('--inset', this.inset + 'px')
    }
    this.markSelection(host)
    // The text of a table can change while its element stays.
    shown.set(host, this)
    const length = () => shown.get(host)!.length
    // CodeMirror measures recycled widgets before the renderer's first
    // microtask. Reserve the previous height until the actual media arrives.
    const cached = this.sizes.measure(this.source)
    if (this.block && cached)
      host.style.setProperty(this.kind === 'mermaid' ? '--diagram-height' : '--preview-height', cached + 'px')
    const resize = new ResizeObserver(([entry]) => {
      if (
        this.block &&
        !host.querySelector('.fr-sized:not(.fr-auto-height)') &&
        entry.contentRect.height > 40 &&
        this.source.length < 32000
      ) {
        const diagram = host.querySelector<HTMLElement>('.fr-diagram')
        if (this.kind !== 'mermaid' || diagram)
          this.sizes.measure(this.source, diagram?.offsetHeight ?? entry.contentRect.height)
      }
      placeCaret(host)
      view.requestMeasure()
    })
    resize.observe(host)
    const start = () => view.posAtDOM(host) + this.lead - (this.editing ? length() : 0)
    const toggle = () => {
      const scroll = view.scrollSnapshot()
      if (this.editing) {
        const anchor = start()
        view.contentDOM.blur()
        view.dispatch({ selection: { anchor }, effects: [revealBlock.of(null), scroll] })
      } else {
        const anchor = this.sourceEdge(view.state.doc, start(), true)
        view.dispatch({ selection: { anchor }, effects: [revealBlock.of(anchor), scroll] })
        view.focus()
      }
    }
    const comment: EditorProps['onMediaComment'] = (range, create) => {
      // Opening the margin can rewrap everything above this block. Preserve
      // its screen position through both the rail and wide-block measurements.
      const top = host.getBoundingClientRect().top
      this.props.onMediaComment(range, create)
      const pin = () => {
        if (!host.isConnected) return
        const dy = host.getBoundingClientRect().top - top
        if (Math.abs(dy) >= 1) view.scrollDOM.scrollTop += dy
      }
      requestAnimationFrame(() => {
        pin()
        requestAnimationFrame(pin)
      })
    }
    const interact = (action: 'select' | 'comment' | 'draw', range?: { from: number; to: number }) => {
      const pos = start()
      const anchor = pos + (range?.from ?? 0)
      const head = pos + (range?.to ?? length())
      if (action === 'select') {
        view.dispatch({ selection: { anchor, head }, userEvent: 'media' })
        settle(view)
        return
      }
      const picked = passage(view.state, anchor, head)
      if (action === 'draw') drawOn(view, picked)
      else comment(picked, false)
    }
    const { frame, stop } = renderBlock(
      host,
      this.kind,
      this.source,
      this.props,
      toggle,
      this.editing,
      interact,
      (signal) =>
        view.plugin(liveData)?.connect(signal, this.kind === 'interactive' ? this.target : undefined),
      {
        pictures: this.pictures,
        // An edit draws the gallery again, where it was scrolled to.
        left: this.sizes.scrolled.get(this.from) ?? 0,
        scrolled: (left) => {
          this.sizes.scrolled.set(start(), left)
          placeCaret(host)
        },
      },
    )
    const grid =
      this.kind === 'table' && !this.editing
        ? tableEditor(frame, view, start, this.source, comment)
        : undefined
    const apply =
      this.kind !== 'table' && this.kind !== 'view' && this.kind !== 'gallery'
        ? resizable(frame, this.sizes.get(this.from, this.kind), (size) => {
            const from = start()
            this.sizes.set(from, from + length(), this.kind, size)
          })
        : undefined
    if (!this.editing)
      blockMenus.set(host, (target) => {
        const pos = start()
        const image = target.closest<HTMLElement>('[data-image-offset]')
        const anchor = pos + Number(image?.dataset.imageOffset ?? 0)
        const range = passage(view.state, anchor, anchor + Number(image?.dataset.imageLength ?? length()))
        const picture = shown.get(host)!.pictureAt(view.state, host, target, pos)
        const slot = target.closest('.fr-picture') ?? image ?? host
        const video = !!slot.querySelector('video, [data-player]')
        return {
          range,
          comment: () => comment(range, true),
          draw: (image ?? host).querySelector('.fr-draw') ? () => drawOn(view, range) : undefined,
          edit: toggle,
          block: passage(view.state, pos, pos + length()),
          resizes: this.kind !== 'gallery',
          video,
          image:
            (picture && !video && slot.querySelector<HTMLImageElement>('.fr-picture > img')) || undefined,
          remove: picture
            ? () => {
                const inside = this.kind === 'html' || this.kind === 'table'
                const block = inside ? { from: pos, to: pos + length() } : undefined
                view.dispatch(removePicture(view.state, picture, block))
                settle(view)
              }
            : undefined,
        }
      })
    // The browser puts a click beside a block on the nearest text, often the
    // line above, or nowhere. Put the caret on the block's near edge instead.
    if (!this.editing) {
      const element: HTMLElement = host
      const place = (event: MouseEvent, before: boolean) => {
        const pos = view.posAtDOM(host)
        const head = before ? pos : pos + this.lead + length()
        const anchor = event.shiftKey ? view.state.selection.main.anchor : head
        view.dispatch({ selection: { anchor, head }, userEvent: 'select.pointer' })
        view.focus()
      }
      element.addEventListener('mousedown', (event) => {
        const target = event.target as Element
        if (event.button !== 0 || event.detail > 1 || target.closest(controls)) return
        if (this.props.revealMarkup && !host.querySelector('.fr-picture')) return
        const box = drawn(host)
        // Text in the block can be selected and copied. See the click below.
        if (target.closest('.fr-projection')) return
        if (
          this.block &&
          this.kind !== 'math' &&
          target.closest('.fr-body') &&
          !host.querySelector('.fr-picture, .fr-grid')
        )
          return
        event.preventDefault()
        // A click on the formula itself selects it.
        if (this.block && target.closest('.katex-base')) return
        // So does a tap on a picture.
        if (keyboardClosed() && target.closest('.fr-picture')) return
        const { clientX: x, clientY: y } = event
        if (!this.block) place(event, x < box.left + box.width / 2)
        else place(event, x < box.left || (x <= box.right && y < box.top + box.height / 2))
      })
      if (this.block && this.kind !== 'math' && this.kind !== 'mermaid' && this.kind !== 'table')
        element.addEventListener('click', (event) => {
          const target = event.target as Element
          if (event.defaultPrevented || event.button !== 0 || event.detail > 1 || this.props.revealMarkup)
            return
          if (!target.closest('.fr-body') || target.closest(controls) || host.querySelector('.fr-picture'))
            return
          if (window.getSelection()?.isCollapsed) place(event, false)
        })
    }
    // A picture on a line of its own or in a gallery can be dragged elsewhere.
    if (this.block && !this.editing && (this.kind === 'embed' || this.kind === 'gallery')) {
      const element: HTMLElement = host
      element.addEventListener('pointerdown', (event) => {
        const target = event.target as Element
        if (event.button !== 0 || event.pointerType === 'touch' || !target.closest('.fr-picture')) return
        const slot = target.closest<HTMLElement>('[data-image-offset]')
        const one = this.pictures.find(({ from }) => String(from) === slot?.dataset.imageOffset)
        const source = () => {
          const pos = start(),
            line = view.state.doc.lineAt(pos)
          if (line.text.trim() !== this.source.trim()) return null
          return one ? { from: pos + one.from, to: pos + one.to } : { from: pos, to: pos + this.length }
        }
        if (target.closest('button') || !source()) return
        dragMedia(view, slot ?? host, event, source, !!one || isPicture(this.target ?? ''))
      })
    }
    const unwatch = this.sizes.listen(() => apply?.(this.sizes.get(start(), this.kind)))
    cleanup.set(host, () => {
      unwatch()
      resize.disconnect()
      grid?.()
      stop()
    })
    return host
  }
  destroy(host: HTMLElement) {
    cleanup.get(host)?.()
    cleanup.delete(host)
  }
}

export class Checkbox extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  eq(other: Checkbox) {
    return other.checked === this.checked
  }
  toDOM(view: EditorView) {
    const box = document.createElement('input')
    box.className = 'folio-task'
    box.type = 'checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', this.checked ? 'Mark incomplete' : 'Mark complete')
    box.onmousedown = (event) => event.preventDefault()
    box.onchange = () => {
      const from = view.posAtDOM(box) + 1
      view.dispatch({
        changes: {
          from,
          to: view.state.doc.sliceString(from, from + 1) === ']' ? from : from + 1,
          insert: box.checked ? 'x' : ' ',
        },
        annotations: isolateHistory.of('full'),
        userEvent: 'input.toggle',
      })
    }
    return box
  }
}

export class SymbolWidget extends WidgetType {
  constructor(
    readonly name: string,
    readonly label: string,
    // A fixed width in em, such as the list columns a marker stands for.
    readonly width = 0,
  ) {
    super()
  }
  eq(other: SymbolWidget) {
    return this.name === other.name && this.label === other.label && this.width === other.width
  }
  toDOM(view: EditorView) {
    const span = document.createElement('span')
    span.className = `folio-${this.name}`
    if (this.width) {
      span.classList.add('folio-marker')
      span.style.width = this.width + 'em'
    }
    span.textContent = this.label
    span.onclick = () => edit(view, span)
    return span
  }
}

export class CalloutIcon extends WidgetType {
  constructor(readonly name: IconName) {
    super()
  }
  eq(other: CalloutIcon) {
    return this.name === other.name
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'callout-icon'
    span.append(icon(this.name))
    return span
  }
  ignoreEvent() {
    return false
  }
}

export class OpenLink extends WidgetType {
  constructor(
    readonly target: string,
    readonly wiki: boolean,
    readonly open: EditorProps['onLink'],
  ) {
    super()
  }
  eq(other: OpenLink) {
    return this.target === other.target && this.wiki === other.wiki
  }
  toDOM() {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'folio-open-link'
    button.title = `Open ${this.target} (${keys('Mod-Enter')})`
    button.textContent = 'Open'
    button.onmousedown = (event) => event.preventDefault()
    button.onclick = () => this.open(this.target, this.wiki)
    return button
  }
}
