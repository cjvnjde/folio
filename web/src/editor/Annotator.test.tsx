// @vitest-environment jsdom
import { createRoot } from 'react-dom/client'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../api'
import { Annotator } from './Annotator'
import { renderPicture } from './drawing'

vi.mock('./drawing', async (original) => ({
  ...(await original<typeof import('./drawing')>()),
  openPicture: async (base: Entry) => ({
    base,
    image: Object.assign(new Image(), { width: 600, height: 400 }),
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
  return {
    press,
    write: async (text: string, x: number, y: number) => {
      await press('Text')
      const canvas = document.querySelector('.upper-canvas')!
      for (const type of ['mousedown', 'mouseup'])
        (type === 'mousedown' ? canvas : document).dispatchEvent(
          new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 }),
        )
      const input = [...document.querySelectorAll('textarea')].at(-1)!
      input.value = text
      input.selectionStart = input.selectionEnd = text.length
      input.dispatchEvent(new Event('input', { bubbles: true }))
    },
    /** The texts that end up in the saved picture. */
    saved: async () => {
      vi.mocked(renderPicture).mockClear()
      ;[...document.querySelectorAll('button')].find((one) => one.textContent === 'Save')!.click()
      await pause()
      return vi.mocked(renderPicture).mock.lastCall?.[1].map(({ text }) => text)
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
  expect(await saved()).toEqual(['one', 'two'])
})
