import { syntaxTree } from '@codemirror/language'
import type { EditorState } from '@codemirror/state'
import { ViewPlugin, type EditorView } from '@codemirror/view'
import { hasPreview } from '../marks/noteHover'
import { hoverCard } from '../parts/hoverCard'
import { renderPart } from '../render/renderPart'
import { partOf } from '../render/source'
import { readFence } from '../text/codeFence'
import type { Span } from '../text/textChanges'
import type { EditorProps } from '../types'
import type { OtherNotes } from '../views/views'
import { whileResting, type Resting } from '../../ui/rest'
import { shownSections } from './folds'
import type { Section } from './sections'

// The card doesn't scroll. It shows the start of a long section, and this many characters are
// always enough for that.
const MOST_TEXT = 6000
const MOST_HEIGHT = 380
// From the edge of the card to its text, so that this starts where the title does.
const PADDING = 16
// How far the mouse goes from where it pressed before it can ask for something again.
const LEFT = 30

/** The text of a section that a preview has room for, if there is any. */
export function previewText(state: EditorState, { details, hide, to }: Section): Span | null {
  const { doc } = state
  const all = details ? { from: details.body, to: details.end } : { from: hide, to }
  let end = all.from
  for (
    let node = syntaxTree(state).topNode.childAfter(all.from);
    node && node.from < all.to && end - all.from < MOST_TEXT;
    node = node.nextSibling
  ) {
    end = Math.min(node.to, all.to)
    // Something longer can end after any line, unless all of it is needed to draw it.
    const whole = node.name === 'HTMLBlock' || node.name === 'FrameBlock'
    const drawn = node.name === 'FencedCode' && readFence(doc, node).drawn
    if (!whole && !drawn) end = Math.min(end, doc.lineAt(Math.min(end, all.from + MOST_TEXT)).to)
  }
  return /\S/.test(doc.sliceString(all.from, end)) ? { from: all.from, to: end } : null
}

/** The collapsed section whose title or arrow is here. */
function sectionAt(view: EditorView, { target, x, y }: Resting) {
  if (target.closest(hasPreview)) return
  const { state } = view
  const arrow = target.closest<HTMLElement>('.folio-fold')
  const pos = arrow ? view.posAtDOM(arrow) : view.posAtCoords({ x, y })
  if (pos === null) return
  const line = state.doc.lineAt(pos).from
  const shown = shownSections(state).find(({ section }) => section.line === line)
  // Long code shows its first lines anyway.
  if (!shown || shown.open || shown.section.code) return
  // The empty space beside a title isn't part of it.
  const at = !arrow && view.coordsAtPos(pos)
  if (at && (y < at.top || y > at.bottom || Math.abs(x - at.left) > 2 * view.defaultCharacterWidth)) return
  return { section: shown.section, arrow }
}

/** Shows what is in a collapsed section, while the mouse rests on its title. */
export const sectionPreview = (props: () => EditorProps, others: OtherNotes) =>
  ViewPlugin.define((view) => {
    const ends = new AbortController()
    const { signal } = ends
    // Who has just collapsed a section knows what is in it.
    let pressed: PointerEvent | undefined
    view.contentDOM.addEventListener('pointerdown', (event) => void (pressed = event), { signal })
    view.contentDOM.addEventListener(
      'pointermove',
      ({ clientX: x, clientY: y }) => {
        if (pressed && Math.hypot(x - pressed.clientX, y - pressed.clientY) > LEFT) pressed = undefined
      },
      { signal },
    )
    whileResting(
      view.contentDOM,
      (at, shown) => {
        const found = pressed ? undefined : sectionAt(view, at)
        const part = found && previewText(view.state, found.section)
        if (!part) return
        if (found.arrow) hideTitle(found.arrow, shown)
        void showSection(view, found.section, part, props(), others, shown)
      },
      signal,
    )
    return { destroy: () => ends.abort() }
  })

// The browser would put the name of the button over the card.
function hideTitle(button: HTMLElement, shown: AbortSignal) {
  const { title } = button
  button.title = ''
  shown.addEventListener('abort', () => void (button.title = title), { once: true })
}

async function showSection(
  view: EditorView,
  { line, head, details }: Section,
  part: Span,
  props: EditorProps,
  others: OtherNotes,
  shown: AbortSignal,
) {
  const { state } = view
  const marks = /^ {0,3}(?:#{1,6}[ \t]+)?/.exec(state.doc.lineAt(line).text)![0].length
  const start = view.coordsAtPos(details?.title ?? line + marks, 1),
    end = view.coordsAtPos(head, -1)
  if (!start || !end) return
  const beside = { left: start.left - PADDING, top: start.top, bottom: end.bottom }
  const { card, show } = hoverCard(view, 'folio-section-preview', beside, MOST_HEIGHT, shown)
  const host = document.createElement('div')
  host.className = 'fr-widget'
  card.append(host)
  // Pictures come later, and make it longer.
  const observer = new ResizeObserver(() =>
    card.classList.toggle('is-cut', host.scrollHeight > host.clientHeight + 1),
  )
  observer.observe(host)
  shown.addEventListener('abort', () => observer.disconnect(), { once: true })
  try {
    await renderPart(host, partOf(state.doc, syntaxTree(state), part), props, shown, others)
    if (!shown.aborted) show()
  } catch {
    // Without a preview, the section can still be opened.
    card.remove()
  }
}
