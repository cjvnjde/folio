// @vitest-environment jsdom
import '../testing/testDom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { dragSize, edgeNear, hasShape, resizable, rowLimit, widening } from './resizable'
import type { Size } from '../parts/resize'

const rect = (width: number, height: number, left = 0, top = 0) =>
  ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect

/** An empty block. The styles of an element are only known once it is on the page. */
function onPage(html: string) {
  const frame = document.createElement('span')
  frame.innerHTML = html
  document.body.append(frame)
  return frame
}
afterEach(() => document.body.replaceChildren())

/** Pulls a handle of the block this far. */
function pull(frame: HTMLElement, edge: string, dx: number, dy: number) {
  const handle = frame.querySelector(`.fr-${edge}`)!
  const send = (type: string, clientX: number, clientY: number) =>
    handle.dispatchEvent(
      new PointerEvent(type, { clientX, clientY, pointerId: 1, isPrimary: true, bubbles: true }),
    )
  send('pointerdown', 0, 0)
  send('pointermove', dx, dy)
  send('pointerup', dx, dy)
}
const reset = (frame: HTMLElement) =>
  frame.querySelector('.fr-se')!.dispatchEvent(new MouseEvent('click', { detail: 2, bubbles: true }))

describe('a dragged handle', () => {
  const start = { width: 400, height: 200 }

  it('changes one side of a block, or both at a corner', () => {
    expect(dragSize(start, 'n', 120, -200, false)).toEqual({ width: 400, height: 400 })
    expect(dragSize(start, 'w', -40, 90, false)).toEqual({ width: 440, height: 200 })
    expect(dragSize(start, 'sw', -40, 2100, false)).toEqual({ width: 440, height: 2300 })
    expect(dragSize(start, 's', 0, 100000, false)).toEqual({ width: 400, height: 8192 })
  })

  it('keeps the shape of a picture at every side, even past the opposite one', () => {
    expect(dragSize(start, 'nw', 0, -100, true)).toEqual({ width: 600, height: 300 })
    expect(dragSize(start, 'w', 100, 240, true)).toEqual({ width: 300, height: 150 })
    expect(dragSize(start, 's', 70, 50, true)).toEqual({ width: 500, height: 250 })
    const small = dragSize(start, 'nw', 500, 300, true)
    expect(small.height).toBeGreaterThan(0)
    expect(small.width).toBe(2 * small.height)
  })

  // A hand that goes to the side also goes up and down a bit. In a wide picture that makes much
  // more of a difference, so the corner must not follow one direction and then the other.
  it.each([
    ['smaller', -1],
    ['larger', 1],
  ])('makes a picture %s without a jump while the hand is not steady', (_, way) => {
    const wide = { width: 480, height: 200 }
    const widths = Array.from(
      { length: 150 },
      (_, i) => dragSize(wide, 'se', way * i * 2, Math.round(6 * Math.sin(i / 4)), true).width,
    )
    const steps = widths.slice(1).map((width, i) => (width - widths[i]) * way)
    expect(Math.max(...steps)).toBeLessThanOrEqual(8)
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(-4)
    expect(Math.abs(widths.at(-1)! - (480 + way * 298))).toBeLessThan(5)
  })
})

it('keeps the dragged side of a block under the mouse, also where it grows to both sides', () => {
  const room = { text: 700, page: 1200 }
  // On the right, a block as wide as the text or narrower starts where that does.
  const right = (width: number) => (width > 700 ? 350 + width / 2 : width)
  for (const width of [300, 700, 900])
    for (const out of [-350, -120, 0, 80, 150])
      expect(right(width + widening(width, out, room))).toBe(right(width) + out)
  expect(widening(900, 2000, room)).toBe(300)
  // In a list it always starts at the same place, and a picture on its own page is in the middle.
  expect(widening(900, 100, { text: Infinity, page: Infinity })).toBe(100)
  expect(widening(900, 100, { text: 0, page: Infinity })).toBe(200)
})

it('finds the edge or corner that the mouse is close to', () => {
  const near = (x: number, y: number, height = 300) => edgeNear(rect(400, height, 100, 50), 100 + x, 50 + y)
  expect(near(200, 150)).toBe('')
  expect(near(390, 150)).toBe('e')
  expect(near(200, 5)).toBe('n')
  expect(near(3, 290)).toBe('sw')
  // Its outer half lies outside.
  expect(near(405, 304)).toBe('se')
  // A low block has a middle too.
  expect([5, 20, 35].map((y) => near(200, y, 40))).toEqual(['n', '', 's'])
})

it.each([
  [true, 'mermaid', 'graph TD', undefined],
  [true, 'embed', '![[a.png]]', 'a.png'],
  [true, 'embed', '![[a.mp4]]', 'a.mp4'],
  [false, 'embed', '![[a b.pdf#page=2]]', 'a b.pdf#page=2'],
  [true, 'html', '<img src="a.png">\n', undefined],
  [false, 'html', '<p><img src="a.png"> and text</p>', undefined],
  [false, 'embed', '![[Packing list]]', 'Packing list'],
  [false, 'embed', '![[Plan.excalidraw]]', 'Plan.excalidraw'],
  [false, 'embed', '![[page.html]]', 'page.html'],
  [false, 'math', 'x', undefined],
])('says %j to whether %s %j has a shape of its own', (shaped, kind, source, target) => {
  expect(hasShape({ kind, source, target })).toBe(shaped)
})

it('stops a row of pictures when one of them is as wide as the page', () => {
  expect(rowLimit([600, 400, 900], 248)).toBe(400)
  // This one was that wide from the start.
  expect(rowLimit([120, 400, 900], 248)).toBe(400)
  expect(rowLimit([120, 200], 200)).toBe(200)
})

/** A block with one picture, or another element that gives it its shape. */
function block(
  kind: string,
  { size, shaped = true, stops }: { size?: Size; shaped?: boolean; stops?: () => number[] } = {},
) {
  const frame = onPage('<span class="fr-body"><span class="fr-picture"></span></span>')
  const save = vi.fn()
  resizable(frame, { kind, shaped, size, stops, save: (size) => save(size) })
  /** The picture arrives, with 2 to 1 as its shape. */
  const load = () => {
    const image = document.createElement('img')
    image.getBoundingClientRect = () =>
      rect(parseFloat(frame.style.width) || 400, (parseFloat(frame.style.width) || 400) / 2)
    frame.querySelector('.fr-picture')!.append(image)
    image.dispatchEvent(new Event('load'))
  }
  return { frame, save, load, shows: () => [frame.style.width, frame.style.height] }
}

describe('a picture', () => {
  it('has no room around it, whichever side is dragged', () => {
    const { frame, save, load, shows } = block('embed')
    load()
    pull(frame, 'e', -100, 30)
    expect(save).toHaveBeenLastCalledWith({ width: 300, height: 0 })
    pull(frame, 's', 0, 50)
    expect(save).toHaveBeenLastCalledWith({ width: 400, height: 0 })
    expect(shows()).toEqual(['400px', ''])
    reset(frame)
    expect(save).toHaveBeenLastCalledWith(undefined)
    expect(shows()).toEqual(['', ''])
  })

  it('holds at a stop with a line at its edge, and keeps that width', () => {
    const { frame, save, load, shows } = block('embed', { stops: () => [500] })
    load()
    const handle = frame.querySelector('.fr-e')!
    const send = (type: string, clientX: number, time = 16 * clientX) => {
      const event = new PointerEvent(type, { clientX, pointerId: 1, isPrimary: true, bubbles: true })
      Object.defineProperty(event, 'timeStamp', { value: time })
      handle.dispatchEvent(event)
    }
    const line = () => frame.querySelector<HTMLElement>('.fr-stop')!
    const held = () => line().classList.contains('is-held')
    const near = () => Number(line().style.getPropertyValue('--near'))
    send('pointerdown', 0)
    for (let x = 1; x < 50; x++) send('pointermove', x)
    // The line shows long before the edge is there.
    const far = near()
    expect(far).toBeGreaterThan(0)
    expect(line().style.left).toBe('500px')
    for (let x = 50; x < 100; x++) send('pointermove', x)
    expect([shows()[0], held()]).toEqual(['499px', false])
    expect(near()).toBeGreaterThan(far)
    for (let x = 100; x < 107; x++) send('pointermove', x)
    expect([shows()[0], held()]).toEqual(['500px', true])
    send('pointerup', 106)
    expect(save).toHaveBeenLastCalledWith({ width: 500, height: 0 })
    // With the drag, its lines go.
    expect(frame.classList.contains('fr-resizing')).toBe(false)
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(save).toHaveBeenLastCalledWith({ width: 508, height: 0 })
  })

  it('leaves out a height that an older version saved beside the width', () => {
    expect(block('embed', { size: { width: 494, height: 288 } }).shows()).toEqual(['494px', ''])
    expect(block('embed', { size: { width: 494, height: 288 }, shaped: false }).shows()).toEqual([
      '494px',
      '288px',
    ])
  })

  it('takes its width from a height that was asked for before it was there', () => {
    const { load, shows } = block('embed', { size: { width: 0, height: 300 } })
    expect(shows()).toEqual(['', '300px'])
    load()
    expect(shows()).toEqual(['600px', ''])
  })

  it('grows to both sides on a page of its own, where its handles leave out the name', () => {
    const { frame, save, load } = block('asset')
    load()
    expect(frame.querySelector('.fr-handles')!.parentElement!.className).toBe('fr-picture')
    pull(frame, 'e', -50, 0)
    expect(save).toHaveBeenLastCalledWith({ width: 300, height: 0 })
  })

  it('caps corner drags at the page width so vertical drag does not overflow or block shrinking', () => {
    const outer = onPage(
      '<span class="fr-frame"><span class="fr-body"><span class="fr-picture"></span></span></span>',
    )
    outer.className = 'folio-rendered'
    outer.style.setProperty('--ed-text', '740px')
    outer.style.setProperty('--ed-full', '740px')
    const frame = outer.firstElementChild as HTMLElement
    const save = vi.fn()
    resizable(frame, { kind: 'embed', shaped: true, save: (size) => save(size) })
    const image = document.createElement('img')
    image.getBoundingClientRect = () =>
      rect(parseFloat(frame.style.width) || 740, (parseFloat(frame.style.width) || 740) / 3)
    frame.querySelector('.fr-picture')!.append(image)
    image.dispatchEvent(new Event('load'))
    // Dragging diagonally down-right at full page width must not push width past page limit.
    pull(frame, 'se', 120, 120)
    expect(save).toHaveBeenLastCalledWith({ width: 740, height: 0 })
    // Dragging left while drifting downward still shrinks horizontally instead of locking to page width.
    pull(frame, 'se', -80, 40)
    expect(save.mock.lastCall![0].width).toBeLessThan(700)
  })
})

/** Pictures side by side on a page that is 600px wide. Each has a shape and a natural height. */
function row(...pictures: { ratio: number; tall?: number }[]) {
  const frame = onPage('<span class="fr-strip" style="--row-height: 248px; padding-left: 0"></span>')
  const strip = frame.firstElementChild!
  strip.getBoundingClientRect = () => rect(600, 248)
  const save = vi.fn()
  resizable(frame, { kind: 'gallery', save: (size) => save(size) })
  const images = pictures.map(({ ratio, tall = 2000 }) => {
    const picture = document.createElement('span')
    picture.className = 'fr-picture'
    const image = document.createElement('img')
    // As in render.css.
    const high = () => {
      const chosen = parseFloat(frame.style.getPropertyValue('--chosen-height')) || 248
      return Math.min(chosen, tall + Math.max(0, chosen - 248), 600 / ratio)
    }
    image.getBoundingClientRect = () => {
      const before = images.slice(0, images.indexOf(image))
      const left = before.reduce((sum, one) => sum + one.getBoundingClientRect().width + 8, 0)
      return rect(high() * ratio, high(), left)
    }
    picture.append(image)
    strip.append(picture)
    return image
  })
  images.forEach((image) => image.dispatchEvent(new Event('load')))
  const heights = () => images.map((image) => Math.round(image.getBoundingClientRect().height))
  return { frame, save, images, heights }
}

describe('a row of pictures', () => {
  it('has its handles at the picture under the mouse', () => {
    const { frame, images } = row({ ratio: 1 }, { ratio: 1.5 })
    const at = () => frame.querySelector('.fr-handles')!.parentElement!.firstElementChild
    expect(at()).toBe(images[0])
    images[1].dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    expect(at()).toBe(images[1])
  })

  it('gives all of them one height, until the widest fills the page', () => {
    const { frame, save, heights } = row({ ratio: 1 }, { ratio: 1.5 })
    pull(frame, 'se', 0, 52)
    expect(save).toHaveBeenLastCalledWith({ width: 0, height: 300 })
    expect(heights()).toEqual([300, 300])
    pull(frame, 'se', 0, 2000)
    expect(heights()).toEqual([400, 400])
    pull(frame, 'n', 0, 2000)
    expect(heights()).toEqual([48, 48])
    reset(frame)
    expect(save).toHaveBeenLastCalledWith(undefined)
    expect(heights()).toEqual([248, 248])
  })

  it('keeps the dragged side of a later picture under the mouse', () => {
    const { frame, images } = row({ ratio: 1 }, { ratio: 1 })
    images[1].dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
    const right = () => images[1].getBoundingClientRect().right
    const before = right()
    pull(frame, 'e', 60, 0)
    expect(Math.abs(right() - before - 60)).toBeLessThan(2)
  })

  it('makes small pictures larger at once', () => {
    const { frame, heights } = row({ ratio: 1, tall: 100 }, { ratio: 1, tall: 80 })
    expect(heights()).toEqual([100, 80])
    pull(frame, 'se', 0, 30)
    expect(heights()).toEqual([130, 110])
  })
})

describe('a dynamic view', () => {
  /** A view that is 700px wide, like the text around it. A board has a height and cards. */
  function open({ board, size }: { board?: { shown: number; cards: number }; size?: Size } = {}) {
    const block = onPage('<span></span>')
    block.className = 'folio-rendered'
    block.style.setProperty('--ed-text', '700px')
    block.style.setProperty('--ed-full', '1200px')
    const frame = block.firstElementChild as HTMLElement
    if (board) frame.innerHTML = '<span class="view-board"></span>'
    frame.getBoundingClientRect = () => rect(parseFloat(frame.style.width) || 700, 300)
    const save = vi.fn()
    resizable(frame, { kind: 'view', size, save: (size) => save(size) })
    const height = () => parseFloat(frame.style.getPropertyValue('--chosen-height')) || board!.shown
    if (board)
      Object.defineProperties(frame.firstElementChild!, {
        offsetHeight: { get: height },
        // A scroll bar takes 15px.
        clientHeight: { get: () => height() - 15 },
        scrollHeight: { get: () => Math.max(board.cards, height() - 15) },
      })
    const press = (key: string) =>
      frame.querySelector('.fr-se')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    return { frame, save, press }
  }
  const board = { shown: 640, cards: 1000 }

  it('gets wider than the text at both sides, up to the page, and is as high as what it lists', () => {
    const { frame, save } = open()
    pull(frame, 'e', 100, 40)
    expect(save).toHaveBeenLastCalledWith({ width: 900, height: 0 })
    expect([frame.className, frame.style.width, frame.style.height]).toEqual([
      'fr-sized fr-auto-height',
      '900px',
      '',
    ])
    pull(frame, 'w', 200, 0)
    expect(save).toHaveBeenLastCalledWith({ width: 600, height: 0 })
    pull(frame, 'se', 900, 0)
    expect(save).toHaveBeenLastCalledWith({ width: 1200, height: 0 })
    pull(frame, 'w', 900, 0)
    expect(save).toHaveBeenLastCalledWith({ width: 300, height: 0 })
    reset(frame)
    expect(save).toHaveBeenLastCalledWith(undefined)
    expect([frame.className, frame.style.width]).toEqual(['', ''])
  })

  it('has no height without a board', () => {
    const { frame, save, press } = open()
    pull(frame, 'se', 0, 80)
    expect(save).not.toHaveBeenCalled()
    press('ArrowDown')
    expect(save).toHaveBeenLastCalledWith(undefined)
    press('ArrowRight')
    expect(save).toHaveBeenLastCalledWith({ width: 716, height: 0 })
  })

  it('can be a lower board, or one so high that all cards are in view', () => {
    const { frame, save } = open({ board })
    pull(frame, 's', 300, -200)
    expect(save).toHaveBeenLastCalledWith({ width: 0, height: 440 })
    pull(frame, 's', 0, 5000)
    expect(save).toHaveBeenLastCalledWith({ width: 0, height: 1015 })
    pull(frame, 's', 0, -5000)
    expect(save).toHaveBeenLastCalledWith({ width: 0, height: 96 })
  })

  it('keeps the side of a board that is not dragged, although a hand is not steady', () => {
    const { frame, save, press } = open({ board })
    pull(frame, 'se', 100, -20)
    expect(save).toHaveBeenLastCalledWith({ width: 900, height: 0 })
    pull(frame, 'se', 12, -200)
    expect(save).toHaveBeenLastCalledWith({ width: 900, height: 440 })
    pull(frame, 'se', 50, 40)
    expect(save).toHaveBeenLastCalledWith({ width: 1000, height: 480 })
    press('ArrowUp')
    expect(save).toHaveBeenLastCalledWith({ width: 1000, height: 472 })
    pull(frame, 'e', -100, 30)
    expect(save).toHaveBeenLastCalledWith({ width: 800, height: 472 })
  })

  it('stays as wide as the page when only its height changes', () => {
    const { frame, save } = open({ board, size: { width: 1200, height: 0, fullWidth: true } })
    expect(frame.style.width).toBe('var(--ed-full)')
    pull(frame, 's', 0, -100)
    expect(save).toHaveBeenLastCalledWith({ width: 1200, height: 540, fullWidth: true })
  })
})

it('offers one handle while the mouse is close to it, and none to a finger, over a page or a tool', () => {
  const frame = document.createElement('span'),
    page = document.createElement('iframe'),
    tools = document.createElement('span')
  tools.className = 'fr-block-tools'
  frame.append(page, tools)
  frame.getBoundingClientRect = () => rect(400, 300)
  resizable(frame, { kind: 'interactive', save() {} })
  const move = (clientX: number, clientY: number, pointerType = 'mouse', target: Element = frame) => {
    target.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, pointerType, bubbles: true }))
    return [...frame.querySelectorAll<HTMLButtonElement>('.is-near')].map((grip) => grip.value)
  }
  expect(move(200, 150)).toEqual([])
  expect(move(395, 150)).toEqual(['e'])
  expect(move(395, 295)).toEqual(['se'])
  expect(move(200, 150)).toEqual([])
  expect(move(395, 295, 'touch')).toEqual([])
  expect(move(5, 150)).toEqual(['w'])
  expect(move(30, 150, 'mouse', page)).toEqual([])
  expect(move(350, 5)).toEqual(['n'])
  expect(move(350, 10, 'mouse', tools)).toEqual([])
  expect(move(5, 150)).toEqual(['w'])
  frame.dispatchEvent(new PointerEvent('pointerleave'))
  expect(frame.querySelector('.is-near')).toBeNull()
})
