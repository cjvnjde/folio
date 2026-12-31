// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearFolds } from '../../sync/folds'
import { openNote, settled } from '../testing/testNote'

beforeEach(() => clearFolds())
afterEach(() => vi.restoreAllMocks())

interface Recorded {
  target: Element
  frames: Keyframe[]
  options: KeyframeAnimationOptions | number | undefined
}

const filler = (count: number, label = 'Line') =>
  Array.from({ length: count }, (_, i) => `${label} ${i + 1}`).join('\n')

async function setup(
  note: string,
  clientHeight = 400,
  barTopFor?: (open: boolean, computed: number) => number,
) {
  const lineHeight = 20
  const { view } = await openNote(note)
  const { scrollDOM, contentDOM } = view
  scrollDOM.style.overflowY = 'auto'
  const animations: Recorded[] = []
  vi.spyOn(Element.prototype, 'animate').mockImplementation(function (
    this: Element,
    frames: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions,
  ) {
    if (Array.isArray(frames)) animations.push({ target: this, frames, options })
    return { cancel() {}, finished: Promise.resolve() } as unknown as Animation
  })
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
  const lineRect = (element: Element) => {
    const index = [...contentDOM.children].indexOf(element)
    return new DOMRect(0, index * lineHeight - scrollTop, 600, lineHeight)
  }
  const measureChildren = () => {
    for (const child of contentDOM.children) child.getBoundingClientRect = () => lineRect(child)
    for (const frame of scrollDOM.querySelectorAll<HTMLElement>('.folio-code-frame')) {
      frame.getBoundingClientRect = () => {
        const top = parseFloat(frame.style.top) || 0
        const boxHeight = parseFloat(frame.style.height) || 0
        return new DOMRect(0, top - scrollTop, 600, boxHeight)
      }
      const foot = frame.querySelector<HTMLElement>('.folio-code-foot')
      if (foot) {
        foot.getBoundingClientRect = () => {
          const top = parseFloat(frame.style.top) || 0
          const boxHeight = parseFloat(frame.style.height) || 0
          const computed = Math.min(top + boxHeight - 38 - scrollTop, clientHeight - 38)
          const barTop = barTopFor ? barTopFor(frame.classList.contains('is-open'), computed) : computed
          return new DOMRect(0, barTop, 600, 38)
        }
      }
    }
  }
  const observer = new MutationObserver(measureChildren)
  observer.observe(scrollDOM, { childList: true, subtree: true, attributes: true })
  measureChildren()
  view.requestMeasure()
  await settled()
  measureChildren()
  return {
    view,
    animations,
    measure: measureChildren,
    stop: () => observer.disconnect(),
  }
}

it('uses percentage insets for clip-path animations when expanding and collapsing', async () => {
  const note = `Before\n\n<details><summary>Title</summary>\n\n${filler(10, 'Inside')}\n\n</details>\n\nAfter`
  const { view, animations, stop } = await setup(note)
  try {
    const fold = () => view.contentDOM.querySelector<HTMLElement>('.folio-details-title .folio-fold')!
    fold().click()
    await settled()

    const expandClips = animations.flatMap((a) =>
      a.frames.flatMap((f) => (typeof f.clipPath === 'string' ? [f.clipPath] : [])),
    )
    expect(expandClips.length).toBeGreaterThan(0)
    expect(expandClips.every((path) => path.includes('%') && !path.includes('px'))).toBe(true)

    animations.length = 0
    fold().click()
    await settled()

    const collapseClips = animations.flatMap((a) =>
      a.frames.flatMap((f) => (typeof f.clipPath === 'string' ? [f.clipPath] : [])),
    )
    expect(collapseClips.length).toBeGreaterThan(0)
    expect(collapseClips.every((path) => path.includes('%') && !path.includes('px'))).toBe(true)
  } finally {
    stop()
  }
})

it('slides the fade gradient with the bar on Show less and skips it when is-clear is set', async () => {
  const note = `${filler(4)}\n\n\`\`\`js\n${filler(30, 'code')}\n\`\`\`\n\nAfter`
  const { view, animations, measure, stop } = await setup(note, 500)
  try {
    const bar = () => view.scrollDOM.querySelector<HTMLElement>('.folio-code-size')!
    bar().click()
    await settled()
    measure()

    animations.length = 0
    bar().click()
    await settled()

    const fade = animations.find(
      (a) => typeof a.options === 'object' && a.options?.pseudoElement === '::after',
    )
    expect(fade).toBeDefined()
    expect(fade!.frames[0]).toMatchObject({ opacity: 0, transform: expect.stringMatching(/^translateY\(\d/) })
    expect(fade!.frames[1]).toMatchObject({ opacity: 1, transform: 'translateY(0px)' })

    // With the caret in the faded lines (.is-clear), the fade stays hidden.
    bar().click()
    await settled()
    measure()
    view.dispatch({ selection: { anchor: view.state.doc.line(18).from } })
    await settled()
    measure()

    animations.length = 0
    bar().click()
    await settled()
    const clearFade = animations.find(
      (a) => typeof a.options === 'object' && a.options?.pseudoElement === '::after',
    )
    expect(clearFade).toBeUndefined()
  } finally {
    stop()
  }
})

it('skips mounting a ghost when collapsing long code moves the bar by less than a pixel', async () => {
  const note = `${filler(4)}\n\n\`\`\`js\n${filler(30, 'code')}\n\`\`\`\n\nAfter`
  let collapsedBarTop = 0
  const { view, animations, measure, stop } = await setup(note, 500, (open, computed) => {
    if (!open) collapsedBarTop = computed
    return open ? collapsedBarTop + 0.25 : computed
  })
  try {
    const bar = () => view.scrollDOM.querySelector<HTMLElement>('.folio-code-size')!
    bar().click()
    await settled()
    measure()

    const ghostClips = () =>
      animations.filter(
        (a) =>
          a.target.classList.contains('folio-ghost') &&
          a.frames.some((frame) => typeof frame.clipPath === 'string'),
      )

    animations.length = 0
    bar().click()
    await settled()
    expect(ghostClips()).toHaveLength(0)
  } finally {
    stop()
  }
})
