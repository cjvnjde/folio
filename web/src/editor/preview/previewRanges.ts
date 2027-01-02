import { countColumn, type EditorState, type Line, type Range } from '@codemirror/state'
import { Decoration, type DecorationSet, type WidgetType } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { atWords, isQuote } from '../../markdown/quotes'
import { missing, nameFor } from '../../vault/links'
import type { Fence, Hidden } from '../typing/edges'
import { FRAME_ROOM, shownSections } from '../folding/folds'
import { shownAlignments } from '../marks/aligned'
import type { Alignment } from '../text/alignment'
import { galleryAt, isPicture, type Embedded, type Picture } from '../media/gallery'
import { COLUMN, lineMarkers, listColumn, quoteMarks } from '../text/lists'
import { isLocalTarget, openHint } from '../marks/noteHover'
import { OpenEquation } from '../equations/equationWidget'
import {
  inCell,
  inMessage,
  type CellPage,
  type InlineSpan,
  type Link,
  type OpenView,
  type Taken,
} from '../text/presentation'
import type { PreviewSizes } from '../parts/resize'
import type { EditorProps } from '../types'
import { OpenLink, SourceIcon, SourceName } from './inlineWidgets'
import type { OtherNotes } from '../views/views'
import { inText } from '../render/render'
import { CellPart } from '../tables/cellPart'
import { isAudioEmbed, Rendered } from './widgets'

// The part of the note that is drawn, and what the way it is drawn depends on.
export interface Region {
  from: number
  to: number
  focused: boolean
  ime: boolean
  // The block or equation whose Markdown is open for editing.
  revealed: { from: number; to: number } | null
  // The dynamic view or diagram that is open for editing.
  view: OpenView | null
}

export const touchesSelection = ({ selection }: EditorState, from: number, to: number) =>
  selection.ranges.some((range) => range.to >= from && range.from <= to)

// What the preview takes from the editor around it.
export interface PreviewHost {
  props: EditorProps
  open: EditorProps['onLink']
  sizes: PreviewSizes
  others: OtherNotes
}

// What is drawn over the text of a region.
export interface Drawn {
  ranges: DecorationSet
  // Text that is not on the page. Null when the Markdown shows around the caret.
  hidden: DecorationSet | null
  // Characters behind a hidden backslash, which the caret can't come between.
  escapes: DecorationSet
  links: Link[]
  revealed: Region['revealed']
  // The equation that is open for editing.
  equation: Region['revealed']
  view: OpenView | null
  // Whether the caret is drawn on a block, where the browser draws none.
  edge: boolean
  // Where the header ends that is drawn as the property table, or 0.
  header: number
  // The outermost blocks that the selection takes in.
  taken: Taken[]
}

// Collects what is drawn over a region: styles of lines and text, and widgets in
// place of Markdown. previewNodes.ts says which kind of Markdown gets which.
export class PreviewRanges {
  readonly doc: EditorState['doc']
  readonly live: boolean
  readonly formatted: boolean
  readonly message: boolean
  readonly cell: CellPage | null
  // Lines that a widget stands for.
  readonly blocks = new Set<number>()
  // How far the frames of collapsible blocks move each line in.
  readonly insets: Map<number, number>
  revealed: Region['revealed']
  equation: Region['revealed'] = null
  view: OpenView | null
  // Where the last widget ends. What is inside it is not drawn again.
  covered = -1
  edge = false
  header = 0
  private readonly ranges: Range<Decoration>[] = []
  private readonly hidden: Range<Decoration>[] = []
  private readonly escapes: Range<Decoration>[] = []
  private readonly links: Link[] = []
  private taken: Taken[] = []

  constructor(
    readonly state: EditorState,
    readonly region: Region,
    readonly host: PreviewHost,
    readonly tree: Tree,
    folded: boolean,
  ) {
    const { props } = host
    this.doc = state.doc
    this.live = !props.source
    this.formatted = this.live && !props.revealMarkup
    this.message = state.facet(inMessage)
    this.cell = state.facet(inCell)
    this.revealed = region.revealed
    this.view = region.view
    this.insets = this.live && folded ? this.frameInsets() : new Map()
  }

  result(): Drawn {
    this.markTaken()
    return {
      ranges: Decoration.set(this.ranges, true),
      hidden: this.formatted ? Decoration.set(this.hidden, true) : null,
      escapes: Decoration.set(this.escapes, true),
      links: this.links,
      revealed: this.revealed,
      equation: this.equation,
      view: this.view,
      edge: this.edge,
      header: this.header,
      taken: this.taken,
    }
  }

  text(node: { from: number; to: number }) {
    return this.doc.sliceString(node.from, node.to)
  }

  // Whether the caret or some of the selection is here.
  focused(from: number, to: number) {
    return this.state.selection.ranges.some((range) =>
      range.empty
        ? this.region.focused && range.head >= from && range.head <= to
        : range.from < to && range.to > from,
    )
  }

  // Whether the Markdown here shows as it is.
  active(from: number, to: number) {
    return !this.live || (!this.formatted && this.focused(from, to))
  }

  // Where the caret is on a block, when the browser can't draw it there.
  caretAt(start: number, end: number) {
    const { main, ranges } = this.state.selection
    if (!this.region.focused || !main.empty || ranges.length > 1) return null
    const caret = main.head === start ? 'start' : main.head === end ? 'end' : null
    if (caret) this.edge = true
    return caret
  }

  // Remembers a block if the selection takes it in as a whole. Its text goes from `start`
  // to `end`, with hidden Markdown around it. All of that text alone is not the block yet.
  take(from: number, to: number, block: Partial<Taken & { start: number; end: number }> = {}) {
    const { start = from, end = to, widget = false } = block
    const { main } = this.state.selection
    if (!this.formatted || main.empty) return
    if (!(main.from <= from && main.to >= end) && !(main.from <= start && main.to > to)) return
    const inset = block.inset ?? this.insets.get(this.doc.lineAt(from).from) ?? 0
    this.taken.push({ from, to, widget, inset })
  }

  // One tint covers a block with all that is in it, so its text has no highlight of its own.
  private markTaken() {
    let end = -1
    this.taken = this.taken
      .sort((a, b) => a.from - b.from || b.to - a.to)
      .filter(({ from, to }) => from >= end && ((end = to), true))
    for (const { from, to, widget } of this.taken) {
      if (widget) continue
      const last = Math.min(to, this.region.to)
      for (let pos = Math.max(from, this.region.from); pos <= last; pos = this.doc.lineAt(pos).to + 1) {
        const line = this.doc.lineAt(pos).from
        if (!this.blocks.has(line)) this.line(line, 'folio-taken')
      }
    }
  }

  // Styles text.
  mark(from: number, to: number, className: string, attributes?: Record<string, string>) {
    if (from < to) this.ranges.push(Decoration.mark({ class: className, attributes }).range(from, to))
  }

  // Keeps text on one line with the widget at its end.
  together(from: number, to: number) {
    // Without the end, the widget would come after it.
    this.ranges.push(Decoration.mark({ class: 'folio-together', inclusiveEnd: true }).range(from, to))
  }

  // Styles the line that starts here.
  line(from: number, className: string, style?: string) {
    const attributes = style ? { style } : undefined
    this.ranges.push(Decoration.line({ class: className, attributes }).range(from))
  }

  // Styles all lines of a block.
  lines(from: number, to: number, className: string) {
    const start = this.doc.lineAt(Math.max(this.region.from, from)).number,
      end = this.doc.lineAt(Math.min(this.region.to, to)).number
    const style = Decoration.line({ class: className })
    for (let i = start; i <= end; ++i) this.ranges.push(style.range(this.doc.line(i).from))
  }

  // Adds a widget beside the text.
  widget(at: number, widget: WidgetType, side: number, block = false) {
    this.ranges.push(Decoration.widget({ widget, block, side }).range(at))
  }

  // Hides text, or draws a widget in its place.
  replace(
    from: number,
    to: number,
    widget?: WidgetType,
    block = false,
    guard?: InlineSpan | 'prefix',
    // Set on what edges.ts or dictatedMark.ts keeps the caret and ordinary keys out of, and
    // on the mark of a list item, which the caret can stand in front of (see listMark.ts).
    hides?:
      { part: Hidden['part']; fence?: Fence } | { mark: { alone: boolean; ends: boolean } } | { item: true },
  ) {
    if (from >= to) return
    const range = Decoration.replace({ widget, block, guard, ...hides }).range(from, to)
    this.ranges.push(range)
    if (block) this.blocks.add(this.doc.lineAt(from).from)
    if (this.formatted) this.hidden.push(range)
  }

  // Hides the markers around formatted text, or draws a widget in place of the first one.
  pair(from: number, start: number, end: number, to: number, widget?: WidgetType) {
    const span = { from, start, end, to }
    this.replace(from, start, widget, false, span)
    this.replace(end, to, undefined, false, span)
  }

  // Hides the marker in front of a line's text, and the space after it.
  prefix(from: number, to: number, widget?: WidgetType, hides?: { item: true }) {
    if (this.formatted && /[ \t]/.test(this.doc.sliceString(to, to + 1))) ++to
    this.replace(from, to, widget, false, 'prefix', hides)
  }

  // Keeps ordinary keys out of the spaces in front of a nested marker, which belong to that.
  guardIndent(from: number, to: number) {
    if (this.formatted) this.hidden.push(Decoration.replace({ guard: 'prefix' }).range(from, to))
  }

  // Hides the backslash of an escaped character.
  escape(from: number, to: number) {
    this.replace(from, from + 1)
    // Text typed after the hidden backslash would take its place in front of the
    // character.
    if (this.formatted) this.escapes.push(Decoration.mark({}).range(from, to))
    this.mark(from, to, 'folio-plain')
  }

  link(
    from: number,
    to: number,
    labelFrom: number,
    labelTo: number,
    target: string,
    wiki: boolean,
    quote?: string,
  ) {
    if (!target) return
    const { props, open } = this.host
    const editing = this.active(from, to)
    this.links.push({ from, to, start: labelFrom, end: labelTo, target, wiki, quote })
    const cites = !editing && !!quote && isQuote(quote)
    const lost = isLocalTarget(target) && missing(target, wiki, props.doc.path, props.entries)
    // A native title would cover the note preview, which includes the shortcut.
    const attributes = {
      'data-folio-link': quote ? atWords(target, quote) : target,
      'data-wiki': String(wiki),
      ...(quote && this.live && { 'data-quote': quote }),
      [quote || isLocalTarget(target) ? 'aria-description' : 'title']:
        (quote ? `“${quote}” ` : '') + `${openHint} ${target}`,
    }
    const style = `folio-link${lost ? ' is-missing' : ''}`
    if (cites) {
      // Inclusive, or its icon would be in front of it.
      const label = { class: `${style} source-label`, attributes, inclusiveStart: true }
      this.ranges.push(Decoration.mark(label).range(from, to))
    } else this.mark(from, to, style, attributes)
    if (!editing) {
      if (labelFrom < labelTo)
        this.pair(from, labelFrom, labelTo, to, cites ? new SourceIcon(target) : undefined)
      // The caret needs the text itself.
      const name =
        cites && !this.focused(from, to) && nameFor(this.doc.sliceString(labelFrom, labelTo), target)
      if (name)
        this.ranges.push(Decoration.replace({ widget: new SourceName(name) }).range(labelFrom, labelTo))
    } else if (this.live && this.state.selection.main.empty)
      this.widget(to, new OpenLink(target, wiki, quote, open), 1)
  }

  // A picture, or all pictures beside it as one gallery.
  embed(from: number, to: number, source: string, shows: Embedded) {
    const { target, wiki } = shows
    const pictures = this.live && !this.cell && galleryAt(this.tree, this.doc, from)
    if (pictures) {
      const end = pictures.at(-1)!.to
      if (this.render(from, end, 'gallery', this.doc.sliceString(from, end), undefined, pictures))
        for (const one of pictures) this.link(one.from, one.to, one.from, one.to, one.target, one.wiki)
      return
    }
    if (!this.live || this.render(from, to, 'embed', source, target, [], shows))
      this.link(from, to, from, to, target, wiki)
  }

  // Draws a block or an equation in place of its Markdown, or below it while the
  // Markdown is edited. An open equation is edited in its place, as a formula.
  // Returns whether the Markdown shows.
  render(
    from: number,
    to: number,
    kind: Rendered['kind'],
    source: string,
    target?: string,
    pictures: Picture[] = [],
    shows?: Embedded,
  ) {
    const { doc, revealed, cell } = this
    // A picture has its tools as soon as the cell closes.
    if (cell && !inText(kind) && kind !== 'math') {
      const shown = this.active(from, to)
      if (!shown) {
        // The text after a picture starts a new line, where a space isn't seen.
        if (kind === 'embed' && !isAudioEmbed({ kind, target }) && doc.sliceString(to, to + 1) === ' ') to++
        this.replace(from, to, new CellPart(source, cell, this.host.props, this.host.others))
      }
      this.covered = to
      return shown
    }
    const { main } = this.state.selection
    const explicit = revealed !== null && revealed.from >= from && revealed.from <= to
    if (explicit) this.revealed = { from, to }
    // Media alone on an indented or lazy list line is a block of that item. A picture that is
    // indented further, or outside of a list, is moved in by its spaces.
    const line = doc.lineAt(from)
    const media = kind === 'embed' || kind === 'gallery' || kind === 'html'
    const lead =
      media && line.to === to && from > line.from && /^[ \t]+$/.test(doc.sliceString(line.from, from))
        ? from - line.from
        : 0
    const pictured = kind === 'html' ? /^<img\b/i.test(source) : media
    const indent =
      media && (lead || line.from === from)
        ? Math.max(listColumn(this.tree, doc, from), pictured ? countColumn(line.text, 4, lead) : 0)
        : 0
    const selected = this.isSelected(from, to, kind, pictures)
    const opens = kind === 'view' || kind === 'chart' || kind === 'mermaid' || kind === 'embed'
    const open = opens && this.view?.kind === kind && this.view.from >= from && this.view.from <= to
    // The toolbar of an open block shows its Markdown, and the caret beside it does not.
    const editing = explicit || (!selected && !open && this.active(from, to))
    if (open) this.view = { kind, from, to, markdown: editing }
    const block = !cell && !inText(kind) && (line.from === from || lead > 0) && doc.lineAt(to).to === to
    const inset = (block && this.insets.get(line.from)) || 0
    const align = block ? this.alignAt(from) : undefined
    const hides = block ? ({ part: 'block' } as const) : undefined
    if (explicit && (kind === 'math' || kind === 'inlineMath')) {
      this.equation = { from, to }
      const field = new OpenEquation({ kind, source, block, inset, props: this.host.props })
      this.replace(from, to, field, block, undefined, hides)
      this.covered = to
      return false
    }
    // The native caret can't sit beside a block widget. Draw it on the media.
    const caret = block && !editing && !open ? this.caretAt(from - lead, to) : null
    const widget = new Rendered({
      kind,
      source,
      block,
      props: this.host.props,
      sizes: this.host.sizes,
      others: this.host.others,
      from,
      length: to - from,
      editing,
      open,
      selected: selected ? main.from - from : null,
      target,
      lead: editing ? 0 : lead,
      indent: block ? indent : 0,
      caret,
      inset,
      align,
      pictures: pictures.map((one) => ({ ...one, from: one.from - from, to: one.to - from })),
      shows,
    })
    // Keep the same preview alongside the actual editable Markdown, after
    // any inline controls (such as the Open link button).
    if (editing) this.widget(to, widget, 2, block)
    else {
      this.replace(from - lead, to, widget, block, undefined, hides)
      if (!block && pictured) this.moveIn(line, from)
      // A picture that was clicked has a frame, and has to stay in its own colors.
      const framed = selected && media && (kind !== 'embed' || isPicture(target ?? ''))
      const alone = block || (!inText(kind) && this.alone(from, to))
      if (alone && !framed) this.take(from, to, { widget: true })
    }
    this.covered = to
    return editing
  }

  // In a quote, the spaces in front of a picture are as wide as they are elsewhere.
  private moveIn({ from: start, text }: Line, from: number) {
    const marks = quoteMarks(text).length
    const space = text.slice(marks, from - start)
    if (!marks || !space || space.trim()) return
    const width = (countColumn(text, 4, from - start) - countColumn(text, 4, marks)) * COLUMN
    this.mark(start + marks, from, 'folio-indent', { style: `width:${width}em` })
  }

  // Whether nothing but the marker of a list or a quote is on the lines of a block.
  private alone(from: number, to: number) {
    const { doc } = this
    const line = doc.lineAt(from)
    return doc.lineAt(to).to === to && lineMarkers.exec(line.text)![0].length >= from - line.from
  }

  // Whether a block is selected as a whole, or some cells or a picture in it.
  private isSelected(from: number, to: number, kind: Rendered['kind'], pictures: Picture[]) {
    const { main } = this.state.selection
    if (main.empty) return false
    const inside = main.from >= from && main.to <= to
    switch (kind) {
      case 'embed':
      case 'mermaid':
      case 'math':
        return main.from === from && main.to === to
      case 'table':
        return inside
      case 'gallery':
        return pictures.some((one) => main.from === one.from && main.to === one.to)
      case 'html':
        return inside && /^<img\b/i.test(this.doc.sliceString(main.from, main.from + 5))
      default:
        return false
    }
  }

  private alignAt(from: number): Alignment | undefined {
    let found: Alignment | undefined
    for (const block of shownAlignments(this.state)) {
      if (block.from > from) break
      if (from >= block.body && from <= block.end) found = block.align === 'left' ? undefined : block.align
    }
    return found
  }

  private frameInsets() {
    const { doc, region } = this
    const insets = new Map<number, number>()
    for (const { section, open } of shownSections(this.state)) {
      const { from, to, line, head, details } = section
      if (!details) continue
      if (from > region.to) break
      if (to < region.from) continue
      const raw = !this.formatted && this.focused(from, to)
      // The tags inside another block aren't lines on the page.
      if (!raw)
        for (const pos of insets.keys())
          if ((pos >= from && pos < line) || (open && pos >= details.tail && pos <= to)) insets.delete(pos)
      const end = Math.min(region.to, raw ? to : open ? details.tail - 1 : head)
      for (let pos = Math.max(region.from, raw ? from : line); pos <= end; pos = doc.lineAt(pos).to + 1)
        insets.set(doc.lineAt(pos).from, (details.depth + 1) * FRAME_ROOM)
    }
    return insets
  }
}
