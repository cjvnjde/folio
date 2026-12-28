// @vitest-environment jsdom
import '../testing/testDom'
import { beforeEach, expect, it, vi } from 'vitest'
import { arriveSoftly, GROWN, isGrowing } from './waiting'

const animate = vi.fn((_frames: object, _options: object) => ({ cancel() {} }) as Animation)
Element.prototype.animate = animate as unknown as Element['animate']
beforeEach(() => {
  animate.mockClear()
  document.body.replaceChildren()
})

/** A block with a place in it that waits, and is 240 px high meanwhile. */
function open() {
  const block = document.createElement('div')
  block.className = 'fr-widget'
  block.innerHTML = '<span class="fr-frame"><span class="fr-body"></span></span>'
  document.body.append(block)
  let height = 240
  Object.defineProperty(block, 'offsetHeight', { get: () => height })
  arriveSoftly(block, new AbortController().signal)
  const body = block.querySelector<HTMLElement>('.fr-body')!
  return {
    block,
    body,
    /** The place shows, which it does only after a moment. */
    show: (place: Element) =>
      place.dispatchEvent(
        Object.assign(new Event('animationstart', { bubbles: true }), { animationName: 'fr-wait' }),
      ),
    fill: async (content: string, high: number) => {
      height = high
      body.innerHTML = content
      await Promise.resolve()
    },
  }
}

it('leaves alone what was there before one could see that it was not', async () => {
  const { fill } = open()
  await fill('<svg></svg>', 90)
  expect(animate).not.toHaveBeenCalled()
})

it('fades in what one waited for, and brings the block to its height', async () => {
  const { block, body, show, fill } = open()
  show(body)
  await fill('<svg></svg>', 90)
  expect(animate.mock.contexts).toEqual([body, block])
  expect(animate.mock.calls[1][0]).toEqual([
    { height: '240px', overflow: 'clip' },
    { height: '90px', overflow: 'clip' },
  ])
  expect(isGrowing(block)).toBe(true)

  const grown = vi.fn()
  block.addEventListener(GROWN, grown)
  const growth = animate.mock.results[1].value as Animation
  growth.onfinish!({} as AnimationPlaybackEvent)
  expect(isGrowing(block)).toBe(false)
  expect(grown).toHaveBeenCalledOnce()
})

it('goes on at once with the next thing that the block waits for', async () => {
  const { block, body, show, fill } = open()
  show(body)
  await fill('<span class="fr-note"><span class="fr-projection"></span></span>', 240)
  expect(block.classList.contains('fr-late')).toBe(true)
  const text = block.querySelector('.fr-projection')!
  show(text)
  text.append('Hello')
  await Promise.resolve()
  expect(block.classList.contains('fr-late')).toBe(false)
  expect(animate.mock.contexts).toEqual([text])
})
