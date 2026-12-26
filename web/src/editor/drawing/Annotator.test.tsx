// @vitest-environment jsdom
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { Annotator } from './Annotator'
import { renderPicture } from './drawing'

vi.mock('./drawing', async (original) => ({
  ...(await original<typeof import('./drawing')>()),
  openPicture: async (base: Entry) => ({
    base,
    image: Object.defineProperties(new Image(), {
      naturalWidth: { value: 600 },
      naturalHeight: { value: 400 },
    }),
    url: 'data:,',
    objects: [],
    annotated: false,
    lost: false,
  }),
  renderPicture: vi.fn(async () => new File([], 'drawing.png')),
}))

// jsdom has no layout and doesn't draw.
class Observer {
  observe() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', Observer)
const results: Record<string, unknown> = { measureText: { width: 10 }, getImageData: { data: [] } }
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
  const values: Record<string, unknown> = { canvas: this }
  return new Proxy(values, {
    get: (_, key: string) => values[key] ?? (() => results[key]),
  })
} as never
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = () => {}
// It fades out as a popover, which jsdom doesn't have either.
HTMLElement.prototype.showPopover = () => {}
Element.prototype.getAnimations = () => []

const pause = () => new Promise((resolve) => setTimeout(resolve, 30))

async function open() {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const save = vi.fn(async () => {})
  const entry = { id: 'cat', kind: 'asset', path: 'cat.png' } as Entry
  const props = { entry, entries: [entry], assetURL: async () => '', save, restore: vi.fn(), close: vi.fn() }
  root.render(<Annotator {...props} />)
  onTestFinished(() => {
    root.unmount()
    host.remove()
  })
  await vi.waitUntil(() => document.querySelector('canvas'))
  await pause()
  const press = async (label: string) => {
    document.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)!.click()
    await pause()
  }
  const pointer = (type: string, x: number, y: number) =>
    (type === 'mousedown' ? document.querySelector('.upper-canvas')! : document).dispatchEvent(
      new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 }),
    )
  const drag = async ([x, y]: number[], [x2, y2]: number[]) => {
    pointer('mousedown', x, y)
    pointer('mousemove', x2, y2)
    pointer('mouseup', x2, y2)
    await pause()
  }
  return {
    press,
    drag,
    write: async (text: string, x: number, y: number) => {
      await press('Text')
      await drag([x, y], [x, y])
      const input = [...document.querySelectorAll('textarea')].at(-1)!
      input.value = text
      input.selectionStart = input.selectionEnd = text.length
      input.dispatchEvent(new Event('input', { bubbles: true }))
    },
    /** The marks that end up in the saved picture. */
    saved: async () => {
      vi.mocked(renderPicture).mockClear()
      ;[...document.querySelectorAll('button')].find((one) => one.textContent === 'Save')!.click()
      await pause()
      return vi.mocked(renderPicture).mock.lastCall?.[1]
    },
  }
}

it('undoes a text that is still being typed, and brings it back', async () => {
  const { write, press, saved } = await open()
  await write('one', 20, 20)
  await press('Select')
  await write('two', 20, 200)
  await press('Undo')
  expect(document.querySelector('textarea')).toBeNull()
  await press('Redo')
  expect(await saved()).toMatchObject([{ text: 'one' }, { text: 'two' }])
})

it('draws shapes within the picture, and leaves out a mere click', async () => {
  const { drag, press, saved } = await open()
  await press('Line')
  await press('Rectangle')
  await drag([500, 300], [900, 100])
  await drag([10, 10], [11, 11])
  expect(await saved()).toMatchObject([{ type: 'Rect', left: 500, top: 100, width: 100, height: 200 }])
})

it('ends the typing with a click beside the text, and starts another text with the next one', async () => {
  const { drag, write, saved } = await open()
  await write('one', 20, 20)
  await drag([20, 200], [20, 200])
  expect(document.querySelector('textarea')).toBeNull()
  await drag([20, 200], [20, 200])
  expect(document.querySelector('textarea')).not.toBeNull()
  // A text without any words goes away again.
  expect(await saved()).toMatchObject([{ text: 'one' }])
})

it('brings back marks that were deleted', async () => {
  const { drag, press, saved } = await open()
  await press('Line')
  await drag([10, 10], [100, 10])
  await press('Delete all marks')
  await press('Undo')
  expect(await saved()).toMatchObject([{ type: 'Path' }])
})
