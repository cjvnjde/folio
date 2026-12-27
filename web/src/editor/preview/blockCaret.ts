import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { ViewPlugin } from '@codemirror/view'
import { keyboardClosed } from '../../ui/typing'
import { readCallout } from '../marks/callouts'
import type { BlockElement } from '../render/blockElement'
import { formatting } from '../text/presentation'
import { goAfter } from '../typing/afterBlock'
import { hiddenAt } from '../typing/edges'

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
/** Puts the caret that is shown beside a block at the edge of what is drawn. */
export function placeCaret(host: HTMLElement) {
  const end = host.classList.contains('fr-caret-end')
  if (!end && !host.classList.contains('fr-caret-start')) return
  const box = drawn(host)
  const { left, width } = host.getBoundingClientRect()
  const x = (end ? box.right + 3 : box.left - 5) - left
  // A gallery can reach the edge of the page.
  const inside = host.querySelector('.fr-strip') ? Math.min(Math.max(x, 2), width - 4) : x
  host.style.setProperty('--fr-caret', `${inside}px`)
}

/** The end of the code block or callout that this line belongs to. */
export function boxEnd(state: EditorState, pos: number) {
  if (!state.facet(formatting)) return null
  let node = syntaxTree(state).resolveInner(pos, 1)
  while (node.parent && node.parent.name !== 'Document') node = node.parent
  const box =
    node.name === 'FencedCode'
      ? hiddenAt(state, node.to, 'to')
      : node.name === 'Blockquote' && readCallout(state.doc, node)
  return box ? node.to : null
}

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
    const end =
      x < right || event.detail > 1 || event.shiftKey ? null : boxEnd(view.state, view.posAtDOM(row))
    view.contentDOM.dispatchEvent(copy(Math.min(Math.max(x, left + 1), right - 1)))
    if (end === null) return
    // Beside code or a callout, the caret goes after it. A drag from here still selects its text.
    // CodeMirror drops the news of its focus if anything else changes before it is told.
    queueMicrotask(() =>
      view.dispatch({ selection: { anchor: end }, effects: goAfter.of(end), userEvent: 'select.pointer' }),
    )
  }
  scrollDOM.addEventListener('mousedown', press)
  return { destroy: () => scrollDOM.removeEventListener('mousedown', press) }
})

// These have a use of their own for a click.
const controls =
  'button, a, summary, input, select, textarea, audio, video, iframe, canvas, .fr-picture, .fr-grid'

/**
 * Puts the caret on the near edge of a block when one clicks beside it. The
 * browser would put it on the nearest text, often the line above, or nowhere.
 */
export function clickBeside({ host, view, kind, block, revealMarkup, span }: BlockElement) {
  function place(event: MouseEvent, before: boolean) {
    const head = before ? view.posAtDOM(host) : span().to
    const anchor = event.shiftKey ? view.state.selection.main.anchor : head
    view.dispatch({ selection: { anchor, head }, userEvent: 'select.pointer' })
    view.focus()
  }
  host.addEventListener('mousedown', (event) => {
    const target = event.target as Element
    if (event.button !== 0 || event.detail > 1 || target.closest(controls)) return
    if (revealMarkup && !host.querySelector('.fr-picture')) return
    // Text in the block can be selected and copied. See the click below.
    if (target.closest('.fr-projection')) return
    const isText = block && kind !== 'math' && !host.querySelector('.fr-picture, .fr-grid')
    if (isText && target.closest('.fr-body')) return
    event.preventDefault()
    // A click on the formula itself selects it.
    if (block && target.closest('.katex-base')) return
    // So does a tap on a picture.
    if (keyboardClosed() && target.closest('.fr-picture')) return
    const { clientX: x, clientY: y } = event
    const box = drawn(host)
    if (!block) place(event, x < box.left + box.width / 2)
    else place(event, x < box.left || (x <= box.right && y < box.top + box.height / 2))
  })
  if (!block || revealMarkup || kind === 'math' || kind === 'mermaid' || kind === 'table') return
  host.addEventListener('click', (event) => {
    const target = event.target as Element
    if (event.defaultPrevented || event.button !== 0 || event.detail > 1) return
    if (!target.closest('.fr-body') || target.closest(controls) || host.querySelector('.fr-picture')) return
    if (window.getSelection()?.isCollapsed) place(event, false)
  })
}
