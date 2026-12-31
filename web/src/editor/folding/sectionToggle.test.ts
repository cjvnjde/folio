// @vitest-environment jsdom
import type { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { changeSections, clearFolds } from '../../sync/folds'
import { placer } from '../selection/carry'
import { openNote, settled } from '../testing/testNote'
import { collapsed, shownSections } from './folds'

beforeEach(() => clearFolds())
afterEach(() => vi.restoreAllMocks())

function touchEvent(type: string, x: number, y: number, id = 1) {
  const touch = { identifier: id, clientX: x, clientY: y }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [touch] })
  Object.defineProperty(event, 'changedTouches', { value: [touch] })
  return event
}

// Gives the editor scroller and lines real vertical geometry so CodeMirror's scroll anchoring runs.
async function withScrollLayout(view: EditorView, clientHeight = 300, lineHeight = 20) {
  const { scrollDOM, contentDOM } = view
  scrollDOM.style.overflowY = 'auto'
  vi.spyOn(Element.prototype, 'animate').mockImplementation(
    () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation,
  )
  let scrollTop = 0
  const height = () => contentDOM.children.length * lineHeight
  Object.defineProperties(scrollDOM, {
    clientHeight: { configurable: true, get: () => clientHeight },
    clientWidth: { configurable: true, get: () => 600 },
    scrollHeight: { configurable: true, get: height },
    scrollTop: {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, Math.max(0, height() - clientHeight)))
      },
    },
  })
  vi.spyOn(scrollDOM, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 600, clientHeight))
  vi.spyOn(contentDOM, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, -scrollTop, 600, height()),
  )
  const rectOf = (element: Element) => {
    const index = [...contentDOM.children].indexOf(element)
    return new DOMRect(0, index * lineHeight - scrollTop, 600, lineHeight)
  }
  const measureChildren = () => {
    for (const child of contentDOM.children) child.getBoundingClientRect = () => rectOf(child)
  }
  const observer = new MutationObserver(measureChildren)
  observer.observe(contentDOM, { childList: true })
  measureChildren()
  view.requestMeasure()
  await settled()
  return {
    async scrollToBottom() {
      scrollDOM.scrollTop = scrollDOM.scrollHeight
      scrollDOM.dispatchEvent(new Event('scroll'))
      view.requestMeasure()
      await settled()
      return scrollDOM.scrollTop
    },
    stop: () => observer.disconnect(),
  }
}

it('toggles a heading on touch without focusing the editor, and ignores swipes', async () => {
  const { view } = await openNote('# One\n\nHidden body.\n\n# Two\n\nMore.')
  view.contentDOM.blur()
  expect(document.activeElement).not.toBe(view.contentDOM)

  const arrow = view.dom.querySelector<HTMLElement>('.folio-fold')!
  expect(collapsed(view.state)).toHaveLength(0)

  // A touch tap prevents the default editable focus and collapses the heading once.
  arrow.dispatchEvent(touchEvent('touchstart', 20, 20))
  const end = touchEvent('touchend', 21, 21)
  arrow.dispatchEvent(end)
  expect(end.defaultPrevented).toBe(true)
  expect(collapsed(view.state)).toHaveLength(1)
  expect(document.activeElement).not.toBe(view.contentDOM)

  // A follow-up synthetic click right after the tap does not toggle a second time.
  arrow.click()
  expect(collapsed(view.state)).toHaveLength(1)

  // Moving the finger beyond tap distance leaves scrolling alone and does not toggle.
  arrow.dispatchEvent(touchEvent('touchstart', 20, 20))
  arrow.dispatchEvent(touchEvent('touchmove', 20, 48))
  const swipeEnd = touchEvent('touchend', 20, 48)
  arrow.dispatchEvent(swipeEnd)
  expect(swipeEnd.defaultPrevented).toBe(false)
  expect(collapsed(view.state)).toHaveLength(1)
})

const filler = (count: number, label = 'Line') =>
  Array.from({ length: count }, (_, i) => `${label} ${i + 1}`).join('\n')

it('keeps the title in place when expanding a collapsible block while scrolled to the bottom', async () => {
  const note = `${filler(25)}\n\n<details><summary>Title</summary>\n\n${filler(20, 'Inside')}\n\n</details>\n\nEnd`
  const { view } = await openNote(note)
  const layout = await withScrollLayout(view)
  try {
    const before = await layout.scrollToBottom()
    expect(before).toBeGreaterThan(0)
    const title = view.contentDOM.querySelector<HTMLElement>('.folio-details-title')!
    const titleTop = title.getBoundingClientRect().top

    title.querySelector<HTMLElement>('.folio-fold')!.click()
    await settled()
    view.elementAtHeight(0)

    expect(collapsed(view.state)).toEqual([])
    expect(view.scrollDOM.scrollTop).toBe(before)
    expect(title.getBoundingClientRect().top).toBe(titleTop)
  } finally {
    layout.stop()
  }
})

it('keeps the heading in place when expanding a collapsed heading while scrolled to the bottom', async () => {
  const note = `${filler(25)}\n\n## Section\n\n${filler(20, 'Body')}`
  const { view } = await openNote(note)
  const layout = await withScrollLayout(view)
  try {
    const heading = () => view.contentDOM.querySelector<HTMLElement>('.folio-heading')!
    heading().querySelector<HTMLElement>('.folio-fold')!.click()
    await settled()
    expect(collapsed(view.state)).toHaveLength(1)

    const before = await layout.scrollToBottom()
    expect(before).toBeGreaterThan(0)
    const headingTop = heading().getBoundingClientRect().top

    heading().querySelector<HTMLElement>('.folio-fold')!.click()
    await settled()
    view.elementAtHeight(0)

    expect(collapsed(view.state)).toEqual([])
    expect(view.scrollDOM.scrollTop).toBe(before)
    expect(heading().getBoundingClientRect().top).toBe(headingTop)
  } finally {
    layout.stop()
  }
})

it('keeps the code block in place when expanding long code while scrolled to the bottom', async () => {
  const note = `${filler(20)}\n\n\`\`\`js\n${filler(40, 'code')}\n\`\`\`\n\nEnd`
  const { view } = await openNote(note)
  const layout = await withScrollLayout(view)
  try {
    const before = await layout.scrollToBottom()
    expect(before).toBeGreaterThan(0)
    const bar = view.scrollDOM.querySelector<HTMLElement>('.folio-code-size')!
    expect(bar.getAttribute('aria-expanded')).toBe('false')

    bar.click()
    await settled()
    view.elementAtHeight(0)

    expect(collapsed(view.state)).toEqual([])
    expect(view.scrollDOM.scrollTop).toBe(before)
  } finally {
    layout.stop()
  }
})

it('keeps the title in place when a section is expanded from elsewhere while scrolled to the bottom', async () => {
  const note = `${filler(25)}\n\n<details><summary>Title</summary>\n\n${filler(20, 'Inside')}\n\n</details>\n\nEnd`
  const { view } = await openNote(note)
  const layout = await withScrollLayout(view)
  try {
    const before = await layout.scrollToBottom()
    expect(before).toBeGreaterThan(0)
    const { key } = shownSections(view.state)[0].section

    changeSections('note', [{ section: key, turned: true }])
    await settled()
    view.elementAtHeight(0)

    expect(collapsed(view.state)).toEqual([])
    expect(view.scrollDOM.scrollTop).toBe(before)
  } finally {
    layout.stop()
  }
})

it('keeps the title in place when dragging over a collapsed section opens it at the bottom', async () => {
  const note = `${filler(25)}\n\n<details><summary>Title</summary>\n\n${filler(20, 'Inside')}\n\n</details>\n\nEnd`
  const { view } = await openNote(note)
  const layout = await withScrollLayout(view)
  try {
    const before = await layout.scrollToBottom()
    expect(before).toBeGreaterThan(0)
    const title = view.contentDOM.querySelector<HTMLElement>('.folio-details-title')!
    const titleTop = title.getBoundingClientRect().top

    let openOnRest: (() => void) | undefined
    const realTimeout = window.setTimeout.bind(window)
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay === 600 && typeof fn === 'function') {
        openOnRest = fn as () => void
        return 0
      }
      return realTimeout(fn, delay, ...args)
    }) as typeof window.setTimeout)
    const drop = placer(view, () => ({ first: 1, last: 1, prefix: '' }))
    try {
      drop.at(titleTop + 10)
      expect(openOnRest).toBeTypeOf('function')
      openOnRest!()
    } finally {
      drop.stop()
    }
    await settled()
    view.elementAtHeight(0)

    expect(collapsed(view.state)).toEqual([])
    expect(view.scrollDOM.scrollTop).toBe(before)
    expect(title.getBoundingClientRect().top).toBe(titleTop)
  } finally {
    layout.stop()
  }
})
