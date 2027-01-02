// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { holdBottomSpace } from './bottomHold'

interface Setup {
  contentHeight: number
  clientHeight: number
  bottomSpace: number
  extra?: number
}

function makePage({ contentHeight, clientHeight, bottomSpace, extra = 48 }: Setup) {
  const state = { contentHeight, clientHeight, bottomSpace, extra, scrollTop: 0 }
  let resized = () => {}
  let disconnected = false
  let nextFrame = 1
  const frames = new Map<number, FrameRequestCallback>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resized = callback
      }
      observe() {}
      disconnect() {
        disconnected = true
      }
    },
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextFrame++
    frames.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id)
  })
  const scroller = document.createElement('div')
  const content = scroller.appendChild(document.createElement('div'))
  document.body.append(scroller)

  const held = () => parseFloat(content.style.getPropertyValue('--bottom-hold')) || 0
  const paddingBottom = () => Math.max(state.bottomSpace + state.extra, held())
  const height = () => Math.max(state.clientHeight, state.contentHeight + paddingBottom())
  const maxScroll = () => Math.max(0, height() - state.clientHeight)
  const clamp = () => {
    state.scrollTop = Math.max(0, Math.min(state.scrollTop, maxScroll()))
  }

  Object.defineProperties(scroller, {
    clientHeight: { get: () => state.clientHeight },
    scrollHeight: { get: () => height() },
    scrollTop: {
      get: () => state.scrollTop,
      set: (value: number) => {
        state.scrollTop = value
      },
    },
  })
  content.getBoundingClientRect = () => new DOMRect(0, -state.scrollTop, 700, height())
  const realComputedStyle = window.getComputedStyle.bind(window)
  const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    if (element === content)
      return { paddingBottom: `${paddingBottom()}px` } as unknown as CSSStyleDeclaration
    return realComputedStyle(element)
  })

  const flush = () => {
    for (const [id, cb] of [...frames]) {
      frames.delete(id)
      cb(0)
    }
  }
  const onChange = vi.fn()
  const release = holdBottomSpace(scroller, content, onChange)
  onTestFinished(() => {
    release()
    scroller.remove()
    styleSpy.mockRestore()
    vi.unstubAllGlobals()
  })

  return {
    content,
    state,
    onChange,
    release,
    held: () => content.style.getPropertyValue('--bottom-hold'),
    paddingBottom,
    maxScroll,
    pendingFrames: () => frames.size,
    disconnected: () => disconnected,
    scrollTo(top: number) {
      state.scrollTop = top
      scroller.dispatchEvent(new Event('scroll'))
    },
    setBottomSpace(value: number) {
      state.bottomSpace = value
      clamp()
      resized()
      flush()
    },
    resize(next: Partial<Pick<typeof state, 'contentHeight' | 'clientHeight'>>) {
      Object.assign(state, next)
      clamp()
      resized()
      flush()
    },
    triggerResizeWithoutFlush() {
      resized()
    },
  }
}

it('holds the scroll position when chat closes and reclaims space while scrolling up', () => {
  const page = makePage({ contentHeight: 1500, clientHeight: 900, bottomSpace: 634 })
  page.scrollTo(1250)
  expect(page.held()).toBe('650px')

  // Folding the chat sheds the 32px below the viewport without moving the visible text.
  page.setBottomSpace(138)
  expect(page.state.scrollTop).toBe(1250)
  expect(page.held()).toBe('650px')
  expect(page.paddingBottom()).toBe(650)

  // Minimizing or docking the chat keeps the same place.
  page.setBottomSpace(44)
  expect(page.state.scrollTop).toBe(1250)
  expect(page.held()).toBe('650px')

  // Scrolling up gives the extra space back pixel for pixel.
  page.scrollTo(1100)
  expect(page.held()).toBe('500px')
  expect(page.maxScroll()).toBe(1100)

  // Once the end of the page is below the screen again, the hold clears completely.
  page.scrollTo(500)
  expect(page.held()).toBe('')
  expect(page.paddingBottom()).toBe(92)
})

it('does not hold space at the top of a short note and clears it upon returning to the top', () => {
  const page = makePage({ contentHeight: 350, clientHeight: 900, bottomSpace: 634 })
  expect(page.held()).toBe('')

  page.scrollTo(80)
  expect(page.held()).toBe('630px')

  page.setBottomSpace(138)
  expect(page.state.scrollTop).toBe(80)
  expect(page.maxScroll()).toBe(80)

  page.scrollTo(0)
  expect(page.held()).toBe('')
  expect(page.maxScroll()).toBe(0)
})

it('absorbs newly typed content without inflating on overscroll or deletion', () => {
  const page = makePage({ contentHeight: 1500, clientHeight: 900, bottomSpace: 634 })
  page.scrollTo(1250)
  page.setBottomSpace(138)
  expect(page.held()).toBe('650px')

  // Rubber-band overscroll past maxScroll must not stretch the held space.
  page.scrollTo(1320)
  expect(page.held()).toBe('650px')

  // Adding content at the bottom eats into the held space instead of growing scrollHeight.
  page.state.scrollTop = 1250
  page.resize({ contentHeight: 1700 })
  expect(page.held()).toBe('450px')
  expect(page.state.scrollTop).toBe(1250)

  // Deleting content never invents more blank space than was already held.
  page.resize({ contentHeight: 1400 })
  expect(page.held()).toBe('450px')
})

it('tracks viewport growth while chat is open and cleans up on release', () => {
  const page = makePage({ contentHeight: 1500, clientHeight: 900, bottomSpace: 634 })
  page.scrollTo(1000)
  expect(page.held()).toBe('400px')

  page.resize({ clientHeight: 1000 })
  expect(page.held()).toBe('500px')

  page.setBottomSpace(138)
  expect(page.state.scrollTop).toBe(1000)
  expect(page.onChange).toHaveBeenCalled()

  page.triggerResizeWithoutFlush()
  expect(page.pendingFrames()).toBe(1)
  page.release()
  expect(page.disconnected()).toBe(true)
  expect(page.pendingFrames()).toBe(0)
  expect(page.held()).toBe('')
})
