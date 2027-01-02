import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type Transaction } from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet } from '@codemirror/view'
import { enclosing } from '../../markdown/nodes'
import { footnoteText } from '../../markdown/footnotes'
import { blockMotion } from './blockMotion'
import { codeTools } from './codeTools'
import { decorate } from './decorate'
import { openPictures } from '../drawing/editPicture'
import { openMark } from '../marks/dictatedMark'
import { editEquation } from '../equations/equationWidget'
import { foldMotion } from '../folding/foldMotion'
import { sectionPreview } from '../folding/sectionPreview'
import { collapsed, folding, parsed, shownSections } from '../folding/folds'
import { alignment, shownAlignments } from '../marks/aligned'
import { editFootnote, footnoteBox, markerAt } from '../marks/footnoteBox'
import { Hint } from './hints'
import { layouts } from '../render/layout'
import { blockAt, editView, pictureAt, viewTools } from '../render/openView'
import {
  composing,
  drawnHeader,
  formatting,
  inCell,
  inMessage,
  openEquation,
  openView,
  takenBlocks,
  cellDrawing,
  workspace,
  type CellPage,
} from '../text/presentation'
import type { Drawn, Region } from './previewRanges'
import { PreviewSizes } from '../parts/resize'
import { redraw, revealBlock, setView } from '../text/reveal'
import { followMedia } from '../selection/mediaDrag'
import { selectionDrag } from '../selection/selectionDrag'
import { selectionTint } from '../selection/selectionTint'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import { OtherNotes } from '../views/views'
import { marginClicks } from './blockCaret'
import { symbolClicks } from './symbolClicks'

// Live Preview: the note as a page, drawn over its Markdown. previewNodes.ts says
// how each kind of Markdown looks, and this keeps the drawing up to date.

const focus = StateEffect.define<boolean>()
const viewport = StateEffect.define<{ from: number; to: number }>()

// The most text that is drawn at once.
const LIMIT = 128_000

function mapOpen(revealed: Span | null, tr: Transaction): Span | null {
  if (!revealed) return null
  if (tr.docChanged) {
    const from = tr.changes.mapPos(revealed.from, 1),
      to = tr.changes.mapPos(revealed.to, -1)
    // An edit such as undo can take the whole block away.
    return from > to || (from === to && revealed.from < revealed.to) ? null : { from, to }
  }
  // Moving the caret out of the source closes it.
  const head = tr.selection?.main.head
  return head !== undefined && (head < revealed.from || head > revealed.to) ? null : revealed
}

// What stands in for a title goes as soon as there is one.
function withoutHints(ranges: DecorationSet, tr: Transaction) {
  tr.changes.iterChangedRanges((_from, _to, from, to) => {
    if (from < to)
      ranges = ranges.update({
        filterFrom: from,
        filterTo: to,
        filter: (_a, _b, { spec }) => !(spec.widget instanceof Hint),
      })
  })
  return ranges
}

// Replacements spanning line breaks must come directly from state, not a
// ViewPlugin.
function drawing(
  props: () => EditorProps,
  open: EditorProps['onLink'],
  sizes: PreviewSizes,
  others: OtherNotes,
  previous?: EditorView['viewport'],
) {
  // A block can stay on the page after the app has passed other callbacks.
  const callbacks: Pick<EditorProps, 'onLink' | 'onTag' | 'onMediaComment'> = {
    onLink: (...link) => props().onLink(...link),
    onTag: (tag) => props().onTag(tag),
    onMediaComment: (...comment) => props().onMediaComment(...comment),
  }
  const draw = (state: Transaction['state'], region: Region): Region & Drawn => ({
    ...region,
    ...decorate(state, region, { props: { ...props(), ...callbacks }, open, sizes, others }),
  })
  return StateField.define<Region & Drawn>({
    create(state) {
      let end = previous ? previous.to + 2400 : 6000
      // Collapsed text takes no room on the first screen.
      if (!previous) for (const { from, to } of collapsed(state)) if (from < end) end += to - from
      return draw(state, {
        from: previous ? Math.max(0, previous.from - 2400) : 0,
        to: Math.min(state.doc.length, end),
        focused: false,
        ime: false,
        revealed: null,
        view: null,
      })
    },
    update(value, tr) {
      let { from, to, focused, ime } = value
      let changed =
        tr.docChanged ||
        tr.selection != null ||
        syntaxTree(tr.startState) !== syntaxTree(tr.state) ||
        shownSections(tr.startState) !== shownSections(tr.state) ||
        shownAlignments(tr.startState) !== shownAlignments(tr.state)
      if (tr.docChanged) {
        from = tr.changes.mapPos(from, -1)
        to = tr.changes.mapPos(to, 1)
      }
      let revealed = mapOpen(value.revealed, tr),
        view = mapOpen(value.view, tr)
      for (const effect of tr.effects) {
        if (effect.is(viewport)) ({ from, to } = effect.value)
        else if (effect.is(focus)) focused = effect.value
        else if (effect.is(composing)) ime = effect.value
        else if (effect.is(revealBlock))
          revealed = effect.value === null ? null : { from: effect.value, to: effect.value }
        else if (effect.is(setView)) view = effect.value
        else if (!effect.is(redraw)) continue
        changed = true
      }
      if (!changed) return value
      if (props().source) revealed = view = null
      // An edit of its Markdown can make something else of what is open.
      const { doc } = tr.state
      const kind = view && (blockAt(doc, view)?.kind ?? (pictureAt(doc, view) ? ('embed' as const) : null))
      const shown = view && kind && { ...view, kind, markdown: !!value.view?.markdown }
      const region = { from, to, focused, ime, revealed, view: shown }
      if (!ime) return draw(tr.state, region)
      // Drawing the text anew would end the composition.
      return {
        ...value,
        ...region,
        ranges: withoutHints(value.ranges.map(tr.changes), tr),
        hidden: value.hidden?.map(tr.changes) ?? null,
        escapes: value.escapes.map(tr.changes),
        header: tr.changes.mapPos(value.header, -1),
        taken: [],
        equation: value.equation && revealed,
      }
    },
    provide: (field) => [
      EditorView.decorations.from(field, (v) => v.ranges),
      EditorView.atomicRanges.of((view) => view.state.field(field).hidden ?? Decoration.none),
      EditorView.atomicRanges.of((view) => view.state.field(field).escapes),
      EditorView.contentAttributes.from(field, (v): Record<string, string> =>
        v.edge ? { class: 'folio-media-caret' } : v.taken.length ? { class: 'folio-takes-blocks' } : {},
      ),
      takenBlocks.from(field, (v) => v.taken),
      drawnHeader.from(field, (v) => v.header),
      openEquation.from(field, (v) => v.equation),
      openView.from(field, (v) => v.view),
      formatting.from(field, (v) =>
        v.hidden && !v.ime
          ? { hidden: v.hidden, links: v.links, focused: v.focused, revealed: v.revealed, open }
          : null,
      ),
    ],
  })
}
type DrawingField = ReturnType<typeof drawing>

// Draws more of the note as the user reads on, up to a bounded size.
function followViewport(field: DrawingField) {
  return ViewPlugin.define((view) => {
    let pending = 0
    function grow() {
      pending = 0
      if (!view.dom.isConnected) return
      const { from, to } = view.viewport
      let start = Math.max(0, from - 4000),
        end = Math.min(view.state.doc.length, to + 4000)
      const old = view.state.field(field)
      // Reuse decorated blocks on the way back. Bound the work for large notes.
      if (Math.max(old.to, end) - Math.min(old.from, start) <= LIMIT) {
        start = Math.min(start, old.from)
        end = Math.max(end, old.to)
      }
      if (start !== old.from || end !== old.to)
        view.dispatch({ effects: viewport.of({ from: start, to: end }) })
    }
    return {
      update({ viewportChanged, docChanged }) {
        if ((!viewportChanged && !docChanged) || pending) return
        const { from, to } = view.state.field(field)
        if (from <= view.viewport.from && to >= view.viewport.to && to - from < LIMIT) return
        // Coalesce layout changes to a frame. A microtask loop here can starve
        // paint when a tall widget alternates between measured and source height.
        pending = requestAnimationFrame(grow)
      },
      destroy() {
        cancelAnimationFrame(pending)
      },
    }
  })
}

// An open equation, diagram or picture, the toolbars, and the menus that open from them.
const editingTools =
  '.folio-equation, .folio-diagram, .picture-editor, .folio-edit-tools, .folio-diagram-layer, .folio-view-tools, .folio-view-layer, .context-backdrop, [data-base-ui-inert]'

// Closes the Markdown of a block, an equation or the toolbar of a view on a click
// outside of it.
function closeSource(field: DrawingField) {
  return ViewPlugin.define((view) => {
    // Selecting a part of an equation can end outside of it.
    let pressed = false
    const inTools = ({ target }: Event) => !!(target as Element).closest(editingTools)
    const press = (event: Event) => {
      pressed = inTools(event)
    }
    const click = (event: MouseEvent) => {
      // A key can click a button too, without a press.
      const own = pressed || inTools(event)
      pressed = false
      const { revealed, equation, view: shown } = view.state.field(field)
      const open = shown ?? revealed
      if (!open || (own && (equation || shown))) return
      const target = event.target as Element
      if (view.contentDOM.contains(target)) {
        const widget = target.closest('.folio-rendered, .folio-inline-rendered')
        const at = widget && view.posAtDOM(widget)
        // In the text the caret tells whether it is outside.
        const beside = at === open.to || (at === shown?.from && shown?.kind !== 'embed')
        if (!equation && (at === null || beside)) return
      } else if (!equation && (!target.isConnected || target.closest('.folio-language-layer'))) return
      view.dispatch({ effects: [revealBlock.of(null), setView.of(null)] })
    }
    const events = new AbortController()
    const { signal } = events
    document.addEventListener('pointerdown', press, { capture: true, signal })
    document.addEventListener('click', click, { capture: true, signal })
    return { destroy: () => events.abort() }
  })
}

// Opens the tag, the equation, the footnote, the recording, the link, the dynamic view or
// the diagram at the caret.
function openAtCaret(field: DrawingField, props: () => EditorProps, open: EditorProps['onLink']) {
  return (view: EditorView) => {
    const { state } = view
    const pos = state.selection.main.head
    const beside = ([-1, 1] as const).map((side) => syntaxTree(state).resolveInner(pos, side))
    const tag = beside.find((node) => node.name === 'Tag')
    if (tag) {
      props().onTag(state.sliceDoc(tag.from + 1, tag.to))
      return true
    }
    const equation = beside.find(({ name }) => name === 'InlineMath' || name === 'DisplayMath')
    if (equation && state.facet(formatting)) {
      editEquation(view, equation)
      return true
    }
    const footnote = state.facet(formatting) && markerAt(state, pos)
    if (footnote) return editFootnote(view, footnote.from)
    if (openMark(view, pos)) return true
    const block = beside
      .map((node) => enclosing(node, (name) => name === 'FencedCode'))
      .find((node) => node && blockAt(state.doc, node))
    if (block && !props().source) {
      editView(view, block)
      return true
    }
    const link = state.field(field).links.find((l) => l.from <= pos && pos <= l.to)
    if (!link) return false
    open(link.target, link.wiki, undefined, link.quote)
    return true
  }
}

const modified = (event: MouseEvent) => event.ctrlKey || event.metaKey

function clicks(props: () => EditorProps, open: EditorProps['onLink']) {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const target = event.target as Element
      const empty = target.closest('.folio-code-empty')
      if (empty && event.button === 0) {
        event.preventDefault()
        const from = view.posAtDOM(empty)
        view.dispatch({ changes: { from, insert: '\n' }, selection: { anchor: from }, userEvent: 'input' })
        view.focus()
        return true
      }
      if (!modified(event) || !target.closest('[data-folio-link],[data-tag]')) return false
      event.preventDefault()
      return true
    },
    click(event, view) {
      const element = (event.target as Element).closest<HTMLElement>(
        '.folio-tag,[data-folio-link],[data-footnote]',
      )
      if (!element) return false
      const { tag, footnote, folioLink, wiki, quote } = element.dataset
      const { state } = view
      if (tag) {
        const { source, onTag } = props()
        if (source ? !modified(event) : !state.selection.main.empty) return false
        onTag(tag)
        return true
      }
      if (footnote && state.facet(formatting)) return editFootnote(view, view.posAtDOM(element))
      if (footnote && state.selection.main.empty) {
        const anchor = footnoteText(parsed(state), state.doc, footnote)?.from
        if (anchor === undefined) return false
        view.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
        })
        return true
      }
      if (!modified(event) || !folioLink) return false
      open(folioLink, wiki === 'true', undefined, quote)
      return true
    },
  })
}

// Keeps the drawing up to date with what is on the screen and with the focus.
const followView = (field: DrawingField) => [
  followViewport(field),
  EditorView.focusChangeEffect.of((state, focused) => {
    // Switching windows leaves the editor as the active element. Don't
    // collapse/recreate active previews on the way out and back in.
    if (!focused && !document.hasFocus()) return null
    return state.field(field).focused === focused ? null : focus.of(focused)
  }),
]

export function preview(props: () => EditorProps, previous?: EditorView['viewport']) {
  const open: EditorProps['onLink'] = (...link) => props().onLink(...link)
  const { id, text } = props().doc
  const sizes = new PreviewSizes(id, text.replace(/\r\n?/g, '\n'))
  const others = new OtherNotes()
  const field = drawing(props, open, sizes, others, previous)
  return [
    workspace.of({ props, others }),
    cellDrawing.of((page) => cellPreview(props, others, page)),
    folding(props),
    alignment(props),
    foldMotion,
    sectionPreview(props, others),
    field,
    layouts(sizes),
    closeSource(field),
    viewTools(props, others),
    openPictures,
    footnoteBox,
    selectionTint,
    selectionDrag,
    followMedia,
    codeTools(props),
    ViewPlugin.define(() => ({ destroy: sizes.watch() })),
    followView(field),
    marginClicks,
    symbolClicks,
    keymap.of([
      ...blockMotion((state) => state.field(field)),
      { key: 'Mod-Enter', run: openAtCaret(field, props, open) },
    ]),
    clicks(props, open),
  ]
}

/** The same for a message to the assistant, which shows only text and its formatting. */
export function messagePreview(props: () => EditorProps) {
  const open: EditorProps['onLink'] = (...link) => props().onLink(...link)
  const others = new OtherNotes()
  const field = drawing(props, open, new PreviewSizes('', ''), others)
  return [
    inMessage.of(true),
    workspace.of({ props, others }),
    field,
    selectionTint,
    followView(field),
    symbolClicks,
    keymap.of(blockMotion((state) => state.field(field))),
    clicks(props, open),
  ]
}

/** The same for the open cell of a table, which shows what it shows when it is closed. */
function cellPreview(props: () => EditorProps, others: OtherNotes, page: CellPage) {
  const open: EditorProps['onLink'] = (...link) => props().onLink(...link)
  const field = drawing(props, open, new PreviewSizes('', ''), others)
  return [
    inMessage.of(true),
    inCell.of(page),
    workspace.of({ props, others }),
    field,
    closeSource(field),
    followView(field),
    symbolClicks,
    keymap.of([{ key: 'Mod-Enter', run: openAtCaret(field, props, open) }]),
    clicks(props, open),
  ]
}
