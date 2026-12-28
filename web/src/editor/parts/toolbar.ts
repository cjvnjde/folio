import { StateEffect, StateField, type Facet } from '@codemirror/state'
import { EditorView, repositionTooltips, showTooltip, type Tooltip } from '@codemirror/view'
import { isStill, timing } from '../../ui/motion'
import type { Span } from '../text/textChanges'
import './toolbar.css'

/**
 * The toolbar of something that is open for editing. The part that edits it shows the
 * toolbar once it is there, and it goes away when that closes.
 */
export function toolbarFor(opened: Facet<Span | null, Span | null>) {
  const show = StateEffect.define<Tooltip>()
  const field = StateField.define<Tooltip | null>({
    create: () => null,
    update(value, tr) {
      for (const effect of tr.effects) if (effect.is(show)) value = effect.value
      const open = value && tr.state.facet(opened)
      if (!open) return null
      return value!.pos === open.from ? value : { ...value!, pos: open.from }
    },
    provide: (field) => showTooltip.from(field),
  })
  return { show, field }
}

/**
 * Where a toolbar goes: centered below what is open, or at the bottom of the page while that
 * goes on below it.
 */
export function placeBelow(
  view: EditorView,
  tools: Pick<HTMLElement, 'offsetWidth' | 'offsetHeight'>,
  own: DOMRect,
) {
  const page = view.dom.getBoundingClientRect()
  const { offsetWidth: width, offsetHeight: height } = tools
  const lowest = page.bottom - appBars(view).bottom - height - 14
  const left = Math.max(page.left + 8, Math.min((own.left + own.right - width) / 2, page.right - width - 8))
  // CodeMirror hides a toolbar when what it belongs to is outside of the page.
  return {
    top: own.top,
    bottom: Math.min(own.bottom, Math.max(own.top + 40, lowest)),
    left,
    right: own.right,
  }
}

/** How much of the top and the bottom of the page is under the bars of the app. */
export function appBars(view: EditorView) {
  const margins = view.state.facet(EditorView.scrollMargins).map((one) => one(view))
  return {
    top: Math.max(0, ...margins.map((one) => one?.top ?? 0)),
    bottom: Math.max(0, ...margins.map((one) => one?.bottom ?? 0)),
  }
}

/** Lets the toolbar glide when it goes to the other place, below what is open or at the top. */
export function glideTools(view: EditorView) {
  const tools = view.dom.querySelector('.folio-edit-tools')
  if (!tools || isStill()) return
  const before = tools.getBoundingClientRect()
  repositionTooltips(view)
  // CodeMirror has placed it by the time of this.
  view.requestMeasure({
    read: () => {},
    write: () => {
      const { left, top, width } = tools.getBoundingClientRect()
      const [x, y] = [before.left + (before.width - width) / 2 - left, before.top - top]
      if (x || y) tools.animate({ transform: `translate(${x}px, ${y}px)`, offset: 0 }, timing)
    },
  })
}

/** The space between a toolbar and what it is for. */
export const TOOLS_GAP = 6
/** What a toolbar at the top of the page is below, for a bar of the app of this height. */
export const atTop = (bar: number) => bar + 2

/** Where a toolbar goes when what is open covers the page: at the top, below the bar of the app. */
export function placeAtTop(view: EditorView, { offsetWidth: width }: HTMLElement) {
  const page = view.dom.getBoundingClientRect()
  const { top } = appBars(view)
  const left = Math.max(page.left + 8, (page.left + page.right - width) / 2)
  return { top: page.top + top, bottom: page.top + atTop(top), left, right: left + width }
}
