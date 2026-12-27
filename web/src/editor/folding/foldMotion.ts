import { Transaction } from '@codemirror/state'
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view'
import { isStill, timing } from '../../ui/motion'
import { shownSections } from './folds'
import type { Section } from './sections'

// Opening and collapsing a section in motion. The editor lays out the result at
// once, so nothing waits for the animation. Then what is on screen moves there
// from where it was: the text below slides, and its upper edge uncovers or
// covers the text of the section.

// Sent to the scroller for what stands beside the text: with the timing once the
// text has its new place, and without it when the motion is over.
export const FOLD_MOTION = 'folio-fold-motion'

const moved = (y: number) => ({ transform: `translateY(${y}px)` })
// Arrows and frames reach a little into the margin.
const clip = (bottom: number) => ({ clipPath: `inset(0 -40px ${bottom}px -40px)` })

interface Extent {
  // The line with the heading or title, and where the section ends.
  top: number
  head: number
  end: number
}

function extent(view: EditorView, { line, to }: Section): Extent | null {
  let title: DOMRect | undefined,
    end = 0
  for (const child of view.contentDOM.children) {
    const pos = view.posAtDOM(child)
    const rect = child.getBoundingClientRect()
    if (pos > to) break
    end = rect.bottom
    // Outside the drawn part of a long note there is nothing to move.
    if (pos <= line) title = child.classList.contains('cm-gap') ? undefined : rect
  }
  return title ? { top: title.top, head: title.bottom, end } : null
}

// The frame of a collapsible block, and the one with the toolbar of a block of code.
const framesOf = (view: EditorView) =>
  view.scrollDOM.querySelectorAll<HTMLElement>(':is(.folio-details, .folio-code-frame)')

// A picture of the text that is about to be hidden, as far as it is on screen.
function picture(view: EditorView, { head, end }: Extent) {
  const screen = view.scrollDOM.getBoundingClientRect(),
    content = view.contentDOM.getBoundingClientRect()
  const ghost = view.contentDOM.cloneNode() as HTMLElement
  for (const { name } of [...ghost.attributes])
    if (name !== 'class' && name !== 'style') ghost.removeAttribute(name)
  ghost.classList.add('folio-fold-ghost')
  ghost.inert = true
  ghost.ariaHidden = 'true'
  ghost.style.width = content.width + 'px'
  let height = 0
  for (const frame of framesOf(view)) {
    const rect = frame.getBoundingClientRect()
    if (rect.top < head - 1 || rect.top >= end - 1 || rect.top > screen.bottom) continue
    const copy = frame.cloneNode(true) as HTMLElement
    copy.style.left = rect.left - content.left + 'px'
    copy.style.top = rect.top - head + 'px'
    ghost.append(copy)
  }
  for (const child of view.contentDOM.children) {
    const rect = child.getBoundingClientRect()
    if (rect.top < head - 1 || rect.top >= end - 1 || rect.top > screen.bottom) continue
    const copy = child.cloneNode(true) as HTMLElement
    // A copied frame would load its page again.
    for (const frame of copy.querySelectorAll('iframe')) {
      frame.removeAttribute('src')
      frame.removeAttribute('srcdoc')
    }
    ghost.append(copy)
    height = rect.bottom - head
  }
  return height ? { ghost, height } : null
}

function changedSection({ startState, state, changes }: ViewUpdate) {
  const old = shownSections(startState),
    now = shownSections(state)
  if (old === now || !old.length || !now.length) return null
  const before = new Map(old.map((shown) => [changes.mapPos(shown.section.line, 1), shown]))
  for (const { section, open } of now) {
    const was = before.get(section.line)
    if (was && was.open !== open) return { old: was.section, section, open }
  }
  return null
}

class FoldMotion {
  frame = 0
  running: Animation[] = []
  ghost: HTMLElement | null = null
  // What is on screen isn't in its place yet.
  moving = false

  constructor(readonly view: EditorView) {}

  // This runs before the editor changes what is on screen.
  update(update: ViewUpdate) {
    const change = changedSection(update)
    // Typing always shows at once.
    if (change || update.docChanged) this.stop()
    if (!change || update.transactions.some((tr) => tr.annotation(Transaction.remote))) return
    if (isStill()) return
    const { view } = this
    const before = extent(view, change.old)
    if (!before) return
    const hidden = change.open ? null : picture(view, before)
    this.frame = requestAnimationFrame(() => {
      // Finishes the layout, along with the frames and the scrolling.
      view.elementAtHeight(0)
      const after = extent(view, change.section)
      if (after) this.play(before, after, hidden)
    })
  }

  private play(before: Extent, after: Extent, hidden: ReturnType<typeof picture>) {
    const { view } = this
    const screen = view.scrollDOM.getBoundingClientRect()
    if (Math.max(before.top, after.top) < screen.top - 1 || Math.min(before.top, after.top) > screen.bottom)
      return
    const grown = after.end - after.top - (before.end - before.top)
    // There is no need to come from farther away than one screen.
    const travel = Math.sign(grown) * Math.min(Math.abs(grown), screen.height)
    const scrolled = before.top - after.top
    this.notify(timing)
    const animate = (element: Element, keyframes: Keyframe[]) =>
      this.running.push(element.animate(keyframes, timing))
    const slide = (element: Element, from: number) => {
      if (Math.abs(from) >= 1) animate(element, [moved(from), moved(0)])
    }
    const onScreen = ({ top, bottom }: DOMRect, from: number) =>
      Math.min(top, top + from) < screen.bottom && Math.max(bottom, bottom + from) > screen.top

    const elements = [
      ...view.contentDOM.children,
      ...view.scrollDOM.querySelectorAll('.cm-gutterElement, .folio-editor-heading'),
      ...framesOf(view),
    ]
    const places = elements.map((element) => ({ element, rect: element.getBoundingClientRect() }))
    for (const { element, rect } of places) {
      const below = rect.top >= after.end - 1
      const from = below ? scrolled - travel : scrolled
      if (!onScreen(rect, from)) continue
      if (!below && rect.top >= after.head - 1) {
        // Uncovered by the edge of the text below.
        const start = Math.min(1, (rect.top - after.head) / travel),
          end = Math.min(1, (rect.bottom - after.head) / travel)
        if (travel > 0 && rect.height && start < 1)
          animate(element, [
            { ...clip(rect.height), offset: 0 },
            { ...clip(rect.height), offset: Math.max(0, start) },
            { ...clip(end < 1 ? 0 : Math.max(0, rect.bottom - after.head - travel)), offset: end },
            { ...clip(0), offset: 1 },
          ])
      } else if (!below && element.classList.contains('folio-details') && rect.bottom >= after.end - 1)
        animate(element, [{ height: rect.height - travel + 'px' }, { height: rect.height + 'px' }])
      slide(element, from)
    }

    if (hidden && travel < 0) this.cover(hidden, after, travel, scrolled)
    if (!this.running.length) return
    this.moving = true
    this.running[0].finished.then(
      () => {
        this.stop()
        this.notify()
      },
      () => {},
    )
  }

  private notify(detail?: KeyframeAnimationOptions) {
    this.view.scrollDOM.dispatchEvent(new CustomEvent(FOLD_MOTION, { detail }))
  }

  private cover(
    hidden: NonNullable<ReturnType<typeof picture>>,
    after: Extent,
    travel: number,
    scrolled: number,
  ) {
    const { view } = this
    const screen = view.scrollDOM.getBoundingClientRect()
    const { ghost, height } = hidden
    ghost.style.top = after.head - screen.top + view.scrollDOM.scrollTop + 'px'
    ghost.style.left =
      view.contentDOM.getBoundingClientRect().left - screen.left + view.scrollDOM.scrollLeft + 'px'
    view.scrollDOM.append(ghost)
    this.ghost = ghost
    if (Math.abs(scrolled) >= 1) this.running.push(ghost.animate([moved(scrolled), moved(0)], timing))
    this.running.push(
      ghost.animate(
        [
          { ...clip(Math.max(0, height + travel)), offset: 0 },
          { ...clip(Math.max(0, height + travel)), offset: Math.max(0, 1 + height / travel) },
          { ...clip(height), offset: 1 },
        ],
        { ...timing, fill: 'forwards' },
      ),
    )
  }

  private stop() {
    cancelAnimationFrame(this.frame)
    for (const animation of this.running) animation.cancel()
    this.running = []
    this.ghost?.remove()
    this.ghost = null
    this.moving = false
  }

  destroy() {
    this.stop()
  }
}

export const foldMotion = ViewPlugin.fromClass(FoldMotion)
