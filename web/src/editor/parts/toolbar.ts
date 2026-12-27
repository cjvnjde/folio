import { StateEffect, StateField, type Facet } from '@codemirror/state'
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view'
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

/** Where a toolbar goes when what is open covers the page: at the top, below the bar of the app. */
export function placeAtTop(view: EditorView, { offsetWidth: width }: HTMLElement) {
  const page = view.dom.getBoundingClientRect()
  const top = page.top + appBars(view).top
  const left = Math.max(page.left + 8, (page.left + page.right - width) / 2)
  return { top, bottom: top + 2, left, right: left + width }
}
