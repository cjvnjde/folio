import { syntaxTree } from '@codemirror/language'
import { StateEffect, StateField, type Transaction } from '@codemirror/state'
import { Decoration, EditorView, keymap, ViewPlugin } from '@codemirror/view'
import { footnoteStart } from '../markdown/references'
import { resolve } from '../vault/links'
import { blockMotion } from './blockMotion'
import { decorate } from './decorate'
import { editEquation } from './equationWidget'
import { foldMotion } from './foldMotion'
import { collapsed, folding, parsed, shownSections } from './folds'
import { layouts } from './layout'
import { pinnedCodeComment } from './pinnedCode'
import { drawnHeader, formatting, openEquation } from './presentation'
import type { Drawn, Region } from './previewRanges'
import { PreviewSizes } from './resize'
import { redraw, revealBlock } from './reveal'
import type { EditorProps } from './types'
import { marginClicks } from './blockCaret'

// Live Preview: the note as a page, drawn over its Markdown. previewNodes.ts says
// how each kind of Markdown looks, and this keeps the drawing up to date.

export const composing = StateEffect.define<boolean>()
const focus = StateEffect.define<boolean>()
const viewport = StateEffect.define<{ from: number; to: number }>()

// The most text that is drawn at once.
const LIMIT = 128_000

function mapRevealed(revealed: Region['revealed'], tr: Transaction) {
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

// Replacements spanning line breaks must come directly from state, not a
// ViewPlugin.
function drawing(
  props: () => EditorProps,
  open: EditorProps['onLink'],
  sizes: PreviewSizes,
  previous?: EditorView['viewport'],
) {
  const exists = (target: string) => resolve(target, false, props().doc.path, props().entries).length > 0
  // A block can stay on the page after the app has passed other callbacks.
  const callbacks: Pick<EditorProps, 'onLink' | 'onTag' | 'onMediaComment'> = {
    onLink: (...link) => props().onLink(...link),
    onTag: (tag) => props().onTag(tag),
    onMediaComment: (...comment) => props().onMediaComment(...comment),
  }
  const draw = (state: Transaction['state'], region: Region): Region & Drawn => ({
    ...region,
    ...decorate(state, region, { props: { ...props(), ...callbacks }, open, sizes }),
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
      })
    },
    update(value, tr) {
      let { from, to, focused, ime } = value
      let changed =
        tr.docChanged ||
        tr.selection != null ||
        syntaxTree(tr.startState) !== syntaxTree(tr.state) ||
        shownSections(tr.startState) !== shownSections(tr.state)
      if (tr.docChanged) {
        from = tr.changes.mapPos(from, -1)
        to = tr.changes.mapPos(to, 1)
      }
      let revealed = mapRevealed(value.revealed, tr)
      for (const effect of tr.effects) {
        if (effect.is(viewport)) ({ from, to } = effect.value)
        else if (effect.is(focus)) focused = effect.value
        else if (effect.is(composing)) ime = effect.value
        else if (effect.is(revealBlock))
          revealed = effect.value === null ? null : { from: effect.value, to: effect.value }
        else if (!effect.is(redraw)) continue
        changed = true
      }
      if (!changed) return value
      if (props().source) revealed = null
      const region = { from, to, focused, ime, revealed }
      if (!ime) return draw(tr.state, region)
      // Drawing the text anew would end the composition.
      return {
        ...value,
        ...region,
        ranges: value.ranges.map(tr.changes),
        hidden: value.hidden?.map(tr.changes) ?? null,
        escapes: value.escapes.map(tr.changes),
        header: tr.changes.mapPos(value.header, -1),
        equation: value.equation && revealed,
      }
    },
    provide: (field) => [
      EditorView.decorations.from(field, (v) => v.ranges),
      EditorView.atomicRanges.of((view) => view.state.field(field).hidden ?? Decoration.none),
      EditorView.atomicRanges.of((view) => view.state.field(field).escapes),
      EditorView.contentAttributes.from(field, (v): Record<string, string> =>
        v.edge ? { class: 'folio-media-caret' } : {},
      ),
      drawnHeader.from(field, (v) => v.header),
      openEquation.from(field, (v) => v.equation),
      formatting.from(field, (v) =>
        v.hidden && !v.ime
          ? { hidden: v.hidden, links: v.links, focused: v.focused, revealed: v.revealed, open, exists }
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

// Closes the Markdown of a block, or an equation, on a click outside of it.
function closeSource(field: DrawingField) {
  return ViewPlugin.define((view) => {
    // Selecting a part of an equation can end outside of it.
    let pressed = false
    const inEquation = ({ target }: Event) =>
      !!(target as Element).closest('.folio-equation, .folio-equation-tools')
    const press = (event: Event) => {
      pressed = inEquation(event)
    }
    const click = (event: MouseEvent) => {
      // A key can click a button too, without a press.
      const own = pressed || inEquation(event)
      pressed = false
      const { revealed, equation } = view.state.field(field)
      if (!revealed) return
      const target = event.target as Element
      if (equation) {
        if (own) return
      } else if (view.contentDOM.contains(target)) {
        const widget = target.closest('.folio-rendered, .folio-inline-rendered')
        if (!widget || view.posAtDOM(widget) === revealed.to) return
      } else if (!target.isConnected || target.closest('.folio-language-layer')) return
      view.dispatch({ effects: revealBlock.of(null) })
    }
    const events = new AbortController()
    const { signal } = events
    document.addEventListener('pointerdown', press, { capture: true, signal })
    document.addEventListener('click', click, { capture: true, signal })
    return { destroy: () => events.abort() }
  })
}

function saveSizes(sizes: PreviewSizes) {
  return ViewPlugin.define(() => {
    window.addEventListener('pagehide', sizes.flush)
    return {
      destroy() {
        window.removeEventListener('pagehide', sizes.flush)
        sizes.flush()
      },
    }
  })
}

// Opens the tag, the equation or the link at the caret.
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
    const link = state.field(field).links.find((l) => l.from <= pos && pos <= l.to)
    if (!link) return false
    open(link.target, link.wiki)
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
      const { tag, footnote, folioLink, wiki } = element.dataset
      const { state } = view
      if (tag) {
        const { source, onTag } = props()
        if (source ? !modified(event) : !state.selection.main.empty) return false
        onTag(tag)
        return true
      }
      if (footnote && state.selection.main.empty) {
        const anchor = footnoteStart(parsed(state), state.doc, footnote)
        if (anchor === null) return false
        view.dispatch({
          selection: { anchor },
          effects: EditorView.scrollIntoView(anchor, { y: 'center' }),
        })
        return true
      }
      if (!modified(event) || !folioLink) return false
      open(folioLink, wiki === 'true')
      return true
    },
  })
}

export function preview(props: () => EditorProps, previous?: EditorView['viewport']) {
  const open = (target: string, wiki: boolean) => props().onLink(target, wiki)
  const { id, text } = props().doc
  const sizes = new PreviewSizes(id, text.length)
  const field = drawing(props, open, sizes, previous)
  return [
    folding(props),
    foldMotion,
    field,
    layouts(sizes),
    closeSource(field),
    pinnedCodeComment(props),
    saveSizes(sizes),
    followViewport(field),
    EditorView.focusChangeEffect.of((state, focused) => {
      // Switching windows leaves the editor as the active element. Don't
      // collapse/recreate active previews on the way out and back in.
      if (!focused && !document.hasFocus()) return null
      return state.field(field).focused === focused ? null : focus.of(focused)
    }),
    marginClicks,
    keymap.of([
      ...blockMotion((state) => state.field(field)),
      { key: 'Mod-Enter', run: openAtCaret(field, props, open) },
    ]),
    clicks(props, open),
  ]
}
