// @vitest-environment jsdom
import '../testing/testDom'
import { afterEach, expect, it, vi } from 'vitest'
import { clearDrawn } from '../../sync/drawnSizes'
import { picture, type ImageOptions } from './picture'

HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}
HTMLElement.prototype.showPopover = () => {}
Element.prototype.scrollTo = () => {}
Element.prototype.scrollIntoView = () => {}
Element.prototype.getAnimations = () => []

afterEach(() => {
  clearDrawn()
  document.body.replaceChildren()
  vi.useRealTimers()
})

/** A picture whose address is not known yet. */
function open(options: Partial<ImageOptions> = {}) {
  const host = document.createElement('span')
  let resolve!: (url: string) => void, reject!: (error: Error) => void
  const url = new Promise<string>((...both) => ([resolve, reject] = both))
  picture(host, url, { alt: 'Lake', width: 0, ...options }, new AbortController().signal)
  const image = () => host.querySelector('img')!
  return {
    host,
    image,
    resolve,
    reject,
    /** The browser has loaded it, and knows its real size. */
    load: (width: number, height: number) => {
      Object.defineProperties(image(), { naturalWidth: { value: width }, naturalHeight: { value: height } })
      image().dispatchEvent(new Event('load'))
    },
    shape: () => [image().width, image().height, image().className],
  }
}

it('has the shape from the vault while its address is on the way', async () => {
  const { image, shape, resolve, load } = open({ size: [1200, 800], key: 'a' })
  expect(shape()).toEqual([1200, 800, 'fr-loading'])
  expect(image().src).toMatch(/^data:image\/svg/)
  resolve('blob:lake')
  await vi.waitUntil(() => image().src === 'blob:lake')
  expect(shape()).toEqual([1200, 800, 'fr-loading'])
  load(1200, 800)
  expect(shape()).toEqual([1200, 800, ''])
})

it('keeps a chosen width, with the height that belongs to it', () => {
  expect(open({ size: [1200, 800], width: 300 }).shape()).toEqual([300, 200, 'fr-loading'])
})

it('takes its real shape once it is there, and has it from the start the next time', async () => {
  const first = open({ key: 'b' })
  expect(first.shape()).toEqual([480, 320, 'fr-loading'])
  first.resolve('blob:lake')
  await vi.waitUntil(() => first.image().src === 'blob:lake')
  first.load(200, 500)
  expect(first.shape()).toEqual([200, 500, ''])
  expect(open({ key: 'b' }).shape()).toEqual([200, 500, 'fr-loading'])
})

it('says in its place why it could not be loaded', async () => {
  const { host, reject } = open()
  reject(new Error('You are offline'))
  await vi.waitUntil(() => host.textContent.includes('You are offline'))
  expect(host.querySelector('.fr-loading')).toBeNull()
})

it('opens the lightbox on a touch double-tap even when the second tap hits a revealed button', () => {
  vi.useFakeTimers()
  const frame = document.body.appendChild(document.createElement('span'))
  frame.className = 'fr-frame'
  frame.innerHTML =
    '<span class="fr-block-tools"></span><span class="fr-body"><span class="fr-embed"></span></span>'
  const host = frame.querySelector<HTMLElement>('.fr-embed')!
  const draw = vi.fn()
  picture(host, 'https://example.com/lake.png', { alt: 'Lake', width: 0, draw }, new AbortController().signal)
  const img = host.querySelector('img')!
  const drawButton = frame.querySelector<HTMLButtonElement>('[aria-label="Edit image"]')!
  const tap = (target: Element, x: number, y: number, id: number) => {
    const init = {
      clientX: x,
      clientY: y,
      pointerId: id,
      pointerType: 'touch',
      isPrimary: true,
      bubbles: true,
    }
    target.dispatchEvent(new PointerEvent('pointerdown', init))
    target.dispatchEvent(new PointerEvent('pointerup', init))
    target.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }))
  }

  // First tap selects; second quick tap on the freshly revealed Draw icon opens lightbox instead of drawing.
  tap(img, 100, 50, 1)
  vi.advanceTimersByTime(180)
  tap(drawButton, 104, 52, 2)
  expect(draw).not.toHaveBeenCalled()
  expect(document.querySelector('dialog.fr-lightbox')?.hasAttribute('open')).toBe(true)
  document.querySelector<HTMLButtonElement>('dialog.fr-lightbox .fr-close')?.click()
  document.querySelector('dialog.fr-lightbox')?.remove()

  // A deliberate tap on a button after the double-tap window still triggers the button.
  vi.advanceTimersByTime(600)
  tap(img, 100, 50, 3)
  vi.advanceTimersByTime(500)
  tap(drawButton, 100, 50, 4)
  expect(draw).toHaveBeenCalledOnce()
})

it('opens the gallery lightbox on a touch double-tap of a gallery picture', () => {
  vi.useFakeTimers()
  const strip = document.body.appendChild(document.createElement('span'))
  strip.className = 'fr-strip'
  const [slotA, slotB] = [0, 1].map(() => strip.appendChild(document.createElement('span')))
  const signal = new AbortController().signal
  picture(slotA, 'https://example.com/a.png', { alt: 'First', width: 0 }, signal)
  picture(slotB, 'https://example.com/b.png', { alt: 'Second', width: 0 }, signal)
  const imgB = slotB.querySelector('img')!
  const tap = (target: Element, id: number) => {
    const init = {
      clientX: 60,
      clientY: 40,
      pointerId: id,
      pointerType: 'touch',
      isPrimary: true,
      bubbles: true,
    }
    target.dispatchEvent(new PointerEvent('pointerdown', init))
    target.dispatchEvent(new PointerEvent('pointerup', init))
  }
  tap(imgB, 1)
  vi.advanceTimersByTime(150)
  tap(imgB, 2)
  const lightbox = document.querySelector<HTMLDialogElement>('dialog.fr-lightbox-gallery')
  expect(lightbox?.open).toBe(true)
  expect(lightbox?.querySelector('.fr-count')?.textContent).toBe('2 / 2')
})

it('does not open the lightbox when a touch gesture drags or taps far apart', () => {
  vi.useFakeTimers()
  const host = document.body.appendChild(document.createElement('span'))
  picture(host, 'https://example.com/lake.png', { alt: 'Lake', width: 0 }, new AbortController().signal)
  const img = host.querySelector('img')!
  const send = (type: string, x: number, y: number, id: number) =>
    img.dispatchEvent(
      new PointerEvent(type, {
        clientX: x,
        clientY: y,
        pointerId: id,
        pointerType: 'touch',
        isPrimary: true,
        bubbles: true,
      }),
    )

  // Swipe across gallery does not count as a tap.
  send('pointerdown', 100, 50, 1)
  send('pointermove', 130, 50, 1)
  send('pointerup', 130, 50, 1)
  vi.advanceTimersByTime(100)
  send('pointerdown', 130, 50, 2)
  send('pointerup', 130, 50, 2)
  expect(document.querySelector('dialog.fr-lightbox')).toBeNull()

  // Two taps far apart do not trigger double-tap.
  vi.advanceTimersByTime(500)
  send('pointerdown', 20, 20, 3)
  send('pointerup', 20, 20, 3)
  vi.advanceTimersByTime(120)
  send('pointerdown', 150, 20, 4)
  send('pointerup', 150, 20, 4)
  expect(document.querySelector('dialog.fr-lightbox')).toBeNull()
})
