// @vitest-environment jsdom
import '../testing/testDom'
import { expect, it, vi } from 'vitest'
import { dragFrame, partBoxes } from './partFrames'

const box = { x: 10, y: 20, width: 30, height: 5 }

it('has the number of a part only at its first place', () => {
  const words = { id: 3, from: 0, to: 0, quote: 'two lines', file: 'paper', page: 1 }
  const lines = partBoxes(words, [box, { ...box, y: 26 }])
  expect(lines.map(({ className, textContent }) => [className, textContent])).toEqual([
    ['part-box is-words', '3'],
    ['part-box is-words', ''],
  ])
  expect(lines[0].style.cssText).toBe('left: 10%; top: 20%; width: 30%; height: 5%;')
  const detail = {
    id: 1,
    from: 0,
    to: 0,
    quote: '',
    file: 'paper',
    page: 1,
    frame: box,
    image: true,
    sent: true,
  }
  const [frame] = partBoxes(detail, [box])
  expect(frame.className).toBe('part-box is-frame is-sent')
  expect(partBoxes(detail, [box], frame.dataset.part)[0].className).toBe('part-box is-frame is-sent is-lit')
})

function drag(...path: [x: number, y: number][]) {
  const area = document.createElement('div')
  vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 200, 400))
  const send = (type: string, [clientX, clientY]: [number, number]) => {
    const event = new PointerEvent(type, { clientX, clientY, pointerId: 1 })
    area.dispatchEvent(event)
    return event
  }
  const ended = new AbortController()
  const frame = dragFrame(area, send('pointerdown', path[0]), ended.signal)
  for (const point of path.slice(1)) send('pointermove', point)
  return { area, frame, ended, release: () => send('pointerup', path.at(-1)!) }
}

it('draws a frame in every direction, and stays on the page', async () => {
  const { area, frame, release } = drag([150, 300], [140, 250], [50, 200])
  expect(area.querySelector<HTMLElement>('.is-pending')!.style.width).toBe('25%')
  release()
  expect(await frame).toEqual({ x: 0, y: 25, width: 25, height: 25 })
  expect(area.childElementCount).toBe(0)
})

it('takes no frame from a click, or when it is stopped', async () => {
  const click = drag([150, 300], [153, 302])
  click.release()
  expect(await click.frame).toBeUndefined()
  const stopped = drag([150, 300], [250, 400])
  stopped.ended.abort()
  expect(await stopped.frame).toBeUndefined()
  expect(stopped.area.childElementCount).toBe(0)
})
