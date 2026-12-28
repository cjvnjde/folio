// @vitest-environment jsdom
import '../testing/testDom'
import { beforeEach, expect, it, vi } from 'vitest'
import { comeFrom, leaving, travel } from './flight'

const flying: (() => void)[] = []
const animate = vi.fn((_frames: object, _options: object) => {
  const finished = new Promise<void>((resolve) => flying.push(resolve))
  return { finished } as unknown as Animation
})
Element.prototype.animate = animate as unknown as Element['animate']

const inNote = new DOMRect(100, 200, 200, 100)
const overPage = new DOMRect(0, 50, 800, 400)
const at = (element: Element, place: DOMRect) => (element.getBoundingClientRect = () => place)
/** Where the middle of a part is at the start of its movement, and how wide it is. */
function startOf(place: DOMRect, frame: { translate: string; scale: string }) {
  const [x, y] = frame.translate.split(' ').map(parseFloat)
  const scale = Number(frame.scale)
  return new DOMRect(place.left + x, place.top + y, place.width * scale, place.height * scale)
}

let page: HTMLElement, cover: HTMLElement, part: HTMLElement
beforeEach(() => {
  document.body.innerHTML = '<main><div class="cover"><p>Bar</p><div class="part">Picture</div></div></main>'
  page = document.querySelector('main')!
  cover = document.querySelector('.cover')!
  part = document.querySelector('.part')!
  at(page, new DOMRect(0, 0, 800, 600))
  at(part, overPage)
  animate.mockClear()
})
const framesOf = (element: Element) =>
  animate.mock.calls.filter((_, index) => animate.mock.contexts[index] === element).map(([frames]) => frames)
const still = () => page.querySelector<HTMLElement>('.is-still')

it('lets a part come from exactly where it was', () => {
  travel(part, inNote, overPage)
  const [[from, to]] = framesOf(part) as [[never, object]]
  expect(startOf(overPage, from)).toEqual(inNote)
  expect(to).toMatchObject({ translate: '0px 0px', scale: '1' })
})

it('only fades in what has no place to come from', () => {
  comeFrom(cover, part, undefined, overPage)
  expect(framesOf(part)).toEqual([{ opacity: 0, offset: 0 }])
})

it('sends a picture of the page back, while the place in the note is empty', async () => {
  const place = document.createElement('img')
  const leave = leaving(cover, part)
  cover.remove()
  leave(overPage, inNote, place)
  expect(still()!.textContent).toBe('BarPicture')
  expect(still()!.inert).toBe(true)
  expect(framesOf(still()!.querySelector('.part')!)).toHaveLength(1)
  expect(framesOf(place)).toEqual([{ opacity: [0, 0] }])
  for (const arrive of flying) arrive()
  await vi.waitFor(() => expect(still()).toBeNull())
})

it('only fades out when the place in the note is out of sight', () => {
  const place = document.createElement('img')
  leaving(cover, part)(overPage, new DOMRect(100, 900, 200, 100), place)
  expect(framesOf(still()!)).toEqual([{ opacity: 0, offset: 1 }])
  expect(framesOf(place)).toEqual([])
})

it('stands still for an owner who wants less motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  comeFrom(cover, part, inNote, overPage)
  leaving(cover, part)(overPage, inNote)
  expect(animate).not.toHaveBeenCalled()
  expect(still()).toBeNull()
})
