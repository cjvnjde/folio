// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { isPartInView } from './partPlaces'

afterEach(() => void vi.restoreAllMocks())

/** A page from 0 to 400 with a place of a part, and the chat below it, which names the part. */
function open(top: number, height = 20) {
  document.body.innerHTML = `
    <main style="overflow: auto"><p><b data-part="quote:1"></b></p></main>
    <aside><i data-part="quote:1"></i></aside>`
  const [page, place, chat] = ['main', 'b', 'aside'].map((name) => document.querySelector(name)!)
  const at = (element: Element, box: DOMRect) => {
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(box)
    vi.spyOn(element, 'getClientRects').mockReturnValue([box] as unknown as DOMRectList)
  }
  at(page, new DOMRect(0, 0, 600, 400))
  at(place, new DOMRect(50, top, 200, height))
  at(chat.firstElementChild!, new DOMRect(50, 500, 20, 20))
  // From 300 on, the chat is over the page.
  document.elementFromPoint = (_, y) => (y < 300 ? place : chat)
  return isPartInView('quote:1', chat)
}

it('knows whether someone sees a place on the page', () => {
  expect(open(100)).toBe(true)
  // Scrolled away, above or below.
  expect(open(-30)).toBe(false)
  expect(open(420)).toBe(false)
  // Under the floating chat.
  expect(open(350)).toBe(false)
  // Some of a large one is enough.
  expect(open(-900, 950)).toBe(true)
  expect(open(280, 600)).toBe(true)
})
