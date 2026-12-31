// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pageAddress } from '../../vault/address'
import { keepLinkInPlace, markOpenLinks } from './openLinks'
import { file } from '../testing'

const entries = ['A.md', 'B.md'].map((path, at) => file(path, { id: `${at}`.repeat(32) }))
const [a, b] = entries.map((entry) => `<a href="${pageAddress(entry, entries)}">${entry.path}</a>`)

/** A conversation on the page, whose links are `gap` apart from each other. */
function chat(html: string, gap = 10) {
  const composer = document.body.appendChild(document.createElement('div'))
  composer.className = 'ai-composer'
  composer.innerHTML = `<div class="ai-log"><div class="ai-answer">${html}</div></div>`
  const log = composer.querySelector<HTMLElement>('.ai-log')!
  const links = [...log.querySelectorAll('a')]
  links.forEach((link, at) => {
    link.getBoundingClientRect = () => new DOMRect(0, at * gap - log.scrollTop, 10, 10)
  })
  return { composer, log, links }
}
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('marks the links to the open note, and only those', () => {
  const { log, links } = chat(`${a} ${b} ${a} <a href="https://example.com/n/a">Site</a>`)
  const marked = () => links.map((link) => link.getAttribute('aria-current') === 'true')
  markOpenLinks(log, entries[0].id, entries)
  expect(marked()).toEqual([true, false, true, false])
  markOpenLinks(log, entries[1].id, entries)
  expect(marked()).toEqual([false, true, false, false])
  markOpenLinks(log, undefined, entries)
  expect(marked()).toEqual([false, false, false, false])
})

it('keeps a pressed link where it was once the chat is in its new place', () => {
  const before = chat(a + b + a)
  before.log.scrollTop = 5
  keepLinkInPlace(before.links[2])
  // A slow note takes its time.
  vi.advanceTimersByTime(2000)
  before.composer.remove()
  const after = chat(a + b + a, 40)
  vi.advanceTimersByTime(50)
  expect(after.links[2].getBoundingClientRect().top).toBe(15)
  // The panel is still on its way.
  after.links[2].getBoundingClientRect = () => new DOMRect(0, 100 - after.log.scrollTop, 10, 10)
  vi.advanceTimersByTime(50)
  expect(after.links[2].getBoundingClientRect().top).toBe(15)
  // Then the reader goes on.
  vi.advanceTimersByTime(1000)
  after.log.scrollTop = 0
  vi.advanceTimersByTime(100)
  expect(after.log.scrollTop).toBe(0)
})

it('lets the reader scroll at once, and leaves a chat alone that stays in its place', () => {
  const same = chat(a + b)
  keepLinkInPlace(same.links[1])
  same.log.scrollTop = 7
  vi.advanceTimersByTime(100)
  expect(same.log.scrollTop).toBe(7)
  same.composer.remove()
  const after = chat(a + b, 40)
  window.dispatchEvent(new WheelEvent('wheel'))
  vi.advanceTimersByTime(100)
  expect(after.log.scrollTop).toBe(0)
})
