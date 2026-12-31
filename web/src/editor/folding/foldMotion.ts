import { Transaction } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { isStill, timing } from '../../ui/motion'
import { ghostOf } from '../parts/ghost'
import { passes, shownSections } from './folds'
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
// Percentages avoid Chromium's Retina bug where composited `inset(...px)` animations clip by half.
const clip = (bottom: number, total: number, top = 0) => ({
  clipPath: `inset(${(top / total) * 100}% -100% ${(bottom / total) * 100}% -100%)`,
})

interface Extent {
  // The line above what can be hidden, such as the heading or title. It is infinitely far up
  // while it is outside the drawn part of a long note.
  top: number
  head: number
  // Where the section ends.
  end: number
  // The bar at the end of long code.
  bar?: HTMLElement
  barTop: number
}

function extent(view: EditorView, { line, head, to, code }: Section): Extent {
  let title: DOMRect | undefined,
    end = 0
  for (const child of view.contentDOM.children) {
    const pos = view.posAtDOM(child)
    const rect = child.getBoundingClientRect()
    if (pos > to) break
    end = rect.bottom
    if (pos <= (code ? head : line)) title = child.classList.contains('cm-gap') ? undefined : rect
  }
  const bar = code ? codeBar(view, line) : undefined
  return {
    top: title?.top ?? -Infinity,
    head: title?.bottom ?? -Infinity,
    end,
    bar,
    barTop: bar?.getBoundingClientRect().top ?? NaN,
  }
}

// The frame of a collapsible block, and the one with the toolbar of a block of code.
export const framesOf = (view: EditorView) =>
  view.scrollDOM.querySelectorAll<HTMLElement>(':is(.folio-details, .folio-code-frame)')

// The bar at the end of the long code that starts on this line (see codeTools.ts).
function codeBar(view: EditorView, line: number) {
  const { top, bottom } = view.lineBlockAt(line)
  const y = view.documentTop + (top + bottom) / 2
  return [...view.scrollDOM.querySelectorAll<HTMLElement>('.folio-code-foot:not([hidden])')].find((bar) => {
    const frame = bar.parentElement!.getBoundingClientRect()
    return frame.top <= y && frame.bottom > y
  })
}

// A picture of the text that is about to be hidden, as far as it is drawn above the end of
// the screen, and where it is.
function picture(view: EditorView, { head, end }: Extent) {
  const screen = view.scrollDOM.getBoundingClientRect(),
    content = view.contentDOM.getBoundingClientRect()
  const ghost = ghostOf(view)
  let top = NaN,
    bottom = 0
  for (const child of view.contentDOM.children) {
    const rect = child.getBoundingClientRect()
    if (rect.top < head - 1 || rect.top >= end - 1 || rect.top > screen.bottom) continue
    if (child.classList.contains('cm-gap')) continue
    const copy = child.cloneNode(true) as HTMLElement
    // A copied frame would load its page again.
    for (const frame of copy.querySelectorAll('iframe')) {
      frame.removeAttribute('src')
      frame.removeAttribute('srcdoc')
    }
    ghost.append(copy)
    if (!bottom) top = rect.top
    bottom = rect.bottom
  }
  if (!bottom) return null
  for (const frame of framesOf(view)) {
    const rect = frame.getBoundingClientRect()
    if (rect.top < top - 1 || rect.top >= end - 1 || rect.top > screen.bottom) continue
    const copy = frame.cloneNode(true) as HTMLElement
    copy.style.left = rect.left - content.left + 'px'
    copy.style.top = rect.top - top + 'px'
    ghost.prepend(copy)
  }
  return { ghost, top, height: bottom - top }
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
  // How far the page was scrolled when the motion began.
  private place = 0

  constructor(readonly view: EditorView) {}

  // This runs before the editor changes what is on screen.
  update(update: ViewUpdate) {
    const change = changedSection(update)
    // Typing always shows at once.
    if (change || update.docChanged) this.stop()
    if (!change || update.transactions.some((tr) => tr.annotation(Transaction.remote))) return
    const { view } = this
    const before = extent(view, change.old)
    // The caret goes up into the end of long code. What is below that stays where it is, and
    // the lines above the caret come into view.
    const upwards =
      change.open &&
      update.startState.selection.main.head > change.old.to &&
      update.transactions.some(passes) &&
      before.end < view.scrollDOM.getBoundingClientRect().bottom
    if (!upwards && isStill()) return
    const hidden = change.open ? null : picture(view, before)
    this.frame = requestAnimationFrame(() => {
      // Finishes the layout, along with the frames and the scrolling.
      view.elementAtHeight(0)
      const after = extent(view, change.section)
      if (!upwards) return this.play(before, after, hidden)
      view.scrollDOM.scrollTop += after.end - before.end
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) })
      view.elementAtHeight(0)
    })
  }

  private play(before: Extent, after: Extent, hidden: ReturnType<typeof picture>) {
    const { view } = this
    const screen = view.scrollDOM.getBoundingClientRect()
    // Long code that was closed further down comes back to its first lines. The rest of it
    // is covered where it was on the screen.
    const back = !!hidden && !!after.bar && before.head < screen.top
    if (back) before = { ...before, top: after.top, head: after.head }
    if (Math.max(before.top, after.top) < screen.top - 1 || Math.min(before.top, after.top) > screen.bottom)
      return
    const scrolled = before.top - after.top
    // Everything is somewhere else.
    if (!(Math.abs(scrolled) <= screen.height)) return
    const grown = after.end - after.top - (before.end - before.top)
    // There is no need to come from farther away than one screen.
    let travel = Math.sign(grown) * Math.min(Math.abs(grown), screen.height)
    // How far the bar goes. It can stick to the end of the screen while the code is open.
    const reach = after.barTop - (before.barTop - scrolled)
    if (hidden && reach < 0) travel = reach
    if (back && travel > 0) return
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
      const uncovered = !below && rect.top >= after.head - 1
      // Also what is outside of the screen: it can scroll into view before the motion stops.
      if (uncovered && travel > 0 && rect.height) {
        // Uncovered by the edge of the text below.
        const start = Math.min(1, (rect.top - after.head) / travel),
          end = Math.min(1, (rect.bottom - after.head) / travel)
        animate(element, [
          { ...clip(rect.height, rect.height), offset: 0 },
          { ...clip(rect.height, rect.height), offset: Math.max(0, start) },
          { ...clip(end < 1 ? 0 : Math.max(0, rect.bottom - after.head - travel), rect.height), offset: end },
          { ...clip(0, rect.height), offset: 1 },
        ])
      }
      if (!onScreen(rect, from)) continue
      if (!below && !uncovered && element.classList.contains('folio-details') && rect.bottom >= after.end - 1)
        animate(element, [{ height: rect.height - travel + 'px' }, { height: rect.height + 'px' }])
      slide(element, from)
    }
    if (after.bar && travel < 0) {
      slide(after.bar, -travel)
      const frame = after.bar.parentElement!
      if (!frame.classList.contains('is-clear')) {
        const fade = [
          { ...(Math.abs(travel) >= 1 ? moved(-travel) : {}), opacity: 0 },
          { ...(Math.abs(travel) >= 1 ? moved(0) : {}), opacity: 1 },
        ]
        this.running.push(frame.animate(fade, { ...timing, pseudoElement: '::after' }))
      }
    } else if (after.bar && reach > 0) {
      // It goes along with the edge, which can go on below it.
      const offset = Math.min(1, reach / travel)
      animate(after.bar, [moved(-reach), { ...moved(0), offset }, moved(0)])
      // Its background below it grows with the edge. Unlike a height, a scale keeps up with
      // the bar while the page is busy.
      const full = parseFloat(getComputedStyle(after.bar, '::after').height)
      const tall = (scale: number) => ({ transform: `scaleY(${scale})` })
      const cover = [tall(0), { ...tall(0), offset }, tall((travel - reach) / full)]
      this.running.push(after.bar.animate(cover, { ...timing, pseudoElement: '::after' }))
    }

    if (hidden && travel <= -1) this.cover(hidden, after, travel, scrolled, back)
    if (!this.running.length) return
    this.moving = true
    this.place = view.scrollDOM.scrollTop
    this.running[0].finished.then(
      () => this.finish(),
      () => {},
    )
  }

  // What scrolls into view has no part in the motion: nothing would cover it.
  scrolled() {
    if (this.moving && Math.abs(this.view.scrollDOM.scrollTop - this.place) >= 1) this.finish()
  }

  private finish() {
    this.stop()
    this.notify()
  }

  private notify(detail?: KeyframeAnimationOptions) {
    this.view.scrollDOM.dispatchEvent(new CustomEvent(FOLD_MOTION, { detail }))
  }

  private cover(
    hidden: NonNullable<ReturnType<typeof picture>>,
    after: Extent,
    travel: number,
    scrolled: number,
    back: boolean,
  ) {
    const { view } = this
    const screen = view.scrollDOM.getBoundingClientRect()
    const { ghost } = hidden
    const top = back ? hidden.top : after.head
    // The lines that are always visible have their place above this.
    const cut = after.head - top
    const height = hidden.height - cut
    if (height < 1) return
    ghost.style.top = top - screen.top + view.scrollDOM.scrollTop + 'px'
    view.scrollDOM.append(ghost)
    this.ghost = ghost
    if (Math.abs(scrolled) >= 1) this.running.push(ghost.animate([moved(scrolled), moved(0)], timing))
    const total = ghost.getBoundingClientRect().height || hidden.height
    this.running.push(
      ghost.animate(
        [
          { ...clip(Math.max(0, height + travel), total, cut), offset: 0 },
          { ...clip(Math.max(0, height + travel), total, cut), offset: Math.max(0, 1 + height / travel) },
          { ...clip(height, total, cut), offset: 1 },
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

export const foldMotion = ViewPlugin.fromClass(FoldMotion, {
  eventObservers: {
    scroll() {
      this.scrolled()
    },
  },
})
