// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { openNote, settled } from '../testing/testNote'
import { resizeBlock, sizesFor } from '../render/layout'
import { openView } from '../text/presentation'
import { renderPicture } from './drawing'
import { unedited, type Edits } from './drawingFile'
import { editPicture } from './editPicture'

const saved = vi.hoisted(() => ({ edits: undefined as unknown }))
vi.mock('./drawing', async (original) => ({
  ...(await original<typeof import('./drawing')>()),
  openPicture: async (base: Entry) => ({
    base,
    image: Object.defineProperties(new Image(), {
      naturalWidth: { value: 600 },
      naturalHeight: { value: 400 },
    }),
    size: { width: 600, height: 400 },
    url: 'data:,',
    edits: saved.edits ?? unedited,
    edited: !!saved.edits,
    lost: false,
  }),
  renderPicture: vi.fn(async () => new File([], 'cat-edited.png')),
}))

// jsdom doesn't draw, load pictures or have a layout. The picture has a place on the page.
const results: Record<string, unknown> = { measureText: { width: 10 }, getImageData: { data: [] } }
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
  const values: Record<string, unknown> = { canvas: this }
  return new Proxy(values, {
    get: (_, key: string) => values[key] ?? (() => results[key]),
  })
} as never
HTMLImageElement.prototype.decode = () => Promise.resolve()
Object.defineProperty(HTMLImageElement.prototype, 'complete', { get: () => true })
Object.defineProperty(HTMLImageElement.prototype, 'src', {
  get: () => '',
  set(this: HTMLImageElement) {
    queueMicrotask(() => this.dispatchEvent(new Event('load')))
  },
})
Element.prototype.scrollBy = () => {}
// The color field stops listening there. The renderer has a scope of its own in tests.
Object.assign(self, { removeEventListener() {} })
let shown = 600
Element.prototype.getBoundingClientRect = function () {
  if (this.matches('.cm-editor')) return new DOMRect(0, 0, 1000, 900)
  if (this.matches('.fr-picture > img')) return new DOMRect(100, 100, shown, (shown * 2) / 3)
  return new DOMRect()
}

const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 30))
const entry = (path: string) => ({ id: path, kind: 'asset', path }) as Entry

async function open(
  text = 'Before\n\n![[cat.png]]\n\nAfter',
  { width = 600, edits }: { width?: number; edits?: unknown } = {},
) {
  shown = width
  saved.edits = edits
  vi.mocked(renderPicture).mockClear()
  const onError = vi.fn(),
    onUpload = vi.fn(async (_: File) => entry('cat-edited.png'))
  let closed = ''
  const editNote = vi.fn(async (_: string, change: (text: string) => string) => {
    closed = change(note.text())
    return { before: '', after: closed }
  })
  const entries = ['cat.png', 'cat-edited.png'].map(entry)
  const assetURL = async (id: string) => 'data:,' + id
  const note = await openNote(text, { entries, assetURL, onError, onUpload, editNote })
  const { view } = note
  const find = (quote: string, nth = 0) => {
    let from = -1
    for (let i = 0; i <= nth; i++) from = view.state.doc.toString().indexOf(quote, from + 1)
    return { from, to: from + quote.length }
  }
  const editor = () => document.querySelector<HTMLElement>('.picture-editor')
  const button = (label: string) =>
    document.querySelector<HTMLButtonElement>(`.is-picture button[aria-label^="${label}"]`)!
  const press = async (label: string) => {
    button(label).click()
    await pause()
  }
  const pointer = (type: string, x: number, y: number) => {
    const target = type === 'mousedown' ? document.querySelector('.upper-canvas')! : document
    for (const one of [type.replace('mouse', 'pointer'), type])
      target.dispatchEvent(new MouseEvent(one, { clientX: x, clientY: y, bubbles: true, button: 0 }))
  }
  const drag = async ([x, y]: number[], [x2, y2]: number[]) => {
    pointer('mousedown', x, y)
    pointer('mousemove', x2, y2)
    pointer('mouseup', x2, y2)
    await pause()
  }
  const isOpen = () => !!view.state.facet(openView)
  const edit = async (quote = '![[cat.png]]', nth = 0) => {
    await editPicture(view, find(quote, nth))
    // The tools show once the picture is drawn, which takes longer on a busy computer.
    await vi.waitUntil(() => !isOpen() || button('Text'), { timeout: 5000 })
    await pause()
  }
  await edit()
  onTestFinished(pause)
  return {
    ...note,
    editor,
    button,
    press,
    drag,
    edit,
    onError,
    onUpload,
    isOpen,
    /** The note after it was closed and changed. */
    closed: () => closed,
    key: async (key: string, modifiers: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
      document.activeElement!.dispatchEvent(event)
      await pause()
    },
    write: async (text: string, x: number, y: number) => {
      await press('Text')
      await drag([x, y], [x, y])
      const input = [...document.querySelectorAll('textarea')].at(-1)!
      input.value = text
      input.selectionStart = input.selectionEnd = text.length
      input.dispatchEvent(new Event('input', { bubbles: true }))
    },
    /** Keeps the edits, and tells what ends up in the saved picture. */
    keep: async () => {
      await press('Done')
      await vi.waitUntil(() => !editor(), { timeout: 3000 })
      await settled()
      return vi.mocked(renderPicture).mock.lastCall?.[1] as Edits
    },
  }
}

it('undoes a text that is still being typed, and brings it back', async () => {
  const { write, press, keep } = await open()
  await write('one', 20, 20)
  await press('Select')
  await write('two', 20, 200)
  await press('Undo')
  expect(document.querySelector('textarea')).toBeNull()
  await press('Redo')
  expect((await keep()).objects).toMatchObject([{ text: 'one' }, { text: 'two' }])
})

it('draws shapes within the picture, and leaves out a mere click', async () => {
  const { drag, key, keep } = await open()
  await key('r')
  await drag([500, 300], [900, 100])
  await drag([10, 10], [11, 11])
  expect((await keep()).objects).toMatchObject([
    { type: 'Rect', left: 500, top: 100, width: 100, height: 200 },
  ])
})

it('ends the typing with a click beside the text, and starts another text with the next one', async () => {
  const { drag, write, keep } = await open()
  await write('one', 20, 20)
  await drag([20, 200], [20, 200])
  expect(document.querySelector('textarea')).toBeNull()
  await drag([20, 200], [20, 200])
  expect(document.querySelector('textarea')).not.toBeNull()
  // A text without any words goes away again.
  expect((await keep()).objects).toMatchObject([{ text: 'one' }])
})

it('goes back to the original, which can be undone as well', async () => {
  const { drag, press, key, keep, text } = await open()
  await key('l')
  await drag([10, 10], [100, 10])
  await key('c')
  await press('Turn')
  await press('Back to the original')
  await press('Undo')
  expect(await keep()).toMatchObject({ objects: [{ type: 'Path' }], layout: { turn: 1 } })
  expect(text()).toBe('Before\n\n![[./cat-edited.png]]\n\nAfter')
})

it('replaces the picture in its place as one step to undo, with what it shows', async () => {
  const { editor, drag, key, keep, view, text, isOpen } = await open()
  expect(editor()!.closest('.folio-rendered')).not.toBeNull()
  expect(editor()!.classList).not.toContain('is-big')
  await key('l')
  await drag([10, 10], [100, 10])
  await keep()
  expect(isOpen()).toBe(false)
  expect(text()).toBe('Before\n\n![[./cat-edited.png]]\n\nAfter')
  undo(view)
  expect(text()).toBe('Before\n\n![[cat.png]]\n\nAfter')
})

it('leaves the note alone when nothing changed or when the changes are dropped', async () => {
  const { drag, key, press, edit, editor, isOpen, text, onUpload } = await open()
  await key('Escape')
  expect(editor()).toBeNull()
  await edit()
  await key('l')
  await drag([10, 10], [100, 10])
  await press('Discard changes')
  expect(editor()).toBeNull()
  expect(isOpen()).toBe(false)
  expect(text()).toBe('Before\n\n![[cat.png]]\n\nAfter')
  expect(onUpload).not.toHaveBeenCalled()
})

it('keeps the size of what is left of a cropped picture', async () => {
  const text = '![[cat.png|300]]'
  const { key, press, keep, edit, ...note } = await open(text)
  await edit(text)
  await key('c')
  await press('Turn')
  const { layout } = await keep()
  expect(layout).toMatchObject({ turn: 1 })
  // It was 600 pixels wide and is 400 now.
  expect(note.text()).toBe('![[./cat-edited.png|200]]')
})

it.each([
  // A part of a picture that was larger than the note is wide, which has 370 pixels here.
  ['![[cat.png]]', '370px'],
  ['![[cat.png|360]]', '240px'],
])('shows what is kept of %s at once as wide as in the note', async (text, width) => {
  const room = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(370)
  onTestFinished(() => room.mockRestore())
  const { key, press, editor, edit, onUpload } = await open(text, { width: 370 })
  await edit(text)
  await key('c')
  await press('Turn')
  let store = (_: Entry) => {}
  onUpload.mockReturnValueOnce(new Promise((resolve) => (store = resolve)))
  await press('Done')
  expect(document.querySelector<HTMLElement>('.picture-stage')!.style.width).toBe(width)
  store(entry('cat-edited.png'))
  await vi.waitUntil(() => !editor(), { timeout: 3000 })
})

it('keeps the size within its limits when all of a small part comes back', async () => {
  const edits = {
    objects: [],
    layout: { turn: 0, mirror: false, crop: { x: 0, y: 0, width: 20, height: 20 } },
  }
  const { view, press, keep, text } = await open(undefined, { edits })
  const size = { width: 600, height: 600 }
  view.dispatch({ effects: resizeBlock.of({ from: 8, to: 20, kind: 'embed', size }) })
  await press('Back to the original')
  await keep()
  expect(text()).toBe('Before\n\n![[./cat.png]]\n\nAfter')
  expect(sizesFor.get(view)!.get(8, 'embed')).toMatchObject({ width: 8192, height: 5461 })
})

it('points the link at the original again when no edits are left', async () => {
  const edits = { objects: [], layout: { turn: 1, mirror: false } }
  const { press, keep, text, onUpload } = await open(undefined, { edits })
  await press('Back to the original')
  await keep()
  expect(onUpload).not.toHaveBeenCalled()
  expect(text()).toBe('Before\n\n![[./cat.png]]\n\nAfter')
})

it('covers the page for a small picture or one in a line of text', async () => {
  const text = 'A ![[cat.png]] in a line'
  const { editor, button, drag, key, keep, ...note } = await open(text)
  expect(editor()!.classList).toContain('is-big')
  expect(button('Fit picture')).toBeNull()
  await key('l')
  await drag([10, 10], [100, 10])
  await keep()
  expect(note.text()).toBe('A ![[./cat-edited.png]] in a line')
  const small = await open(undefined, { width: 100 })
  expect(small.editor()!.classList).toContain('is-big')
})

it('keeps what was drawn while it covers the page and goes back', async () => {
  const { editor, drag, key, press, keep } = await open()
  await key('l')
  await drag([10, 10], [100, 10])
  await press('Expand picture')
  expect(editor()!.classList).toContain('is-big')
  await press('Fit picture')
  expect(editor()!.closest('.folio-rendered')).not.toBeNull()
  expect((await keep()).objects).toHaveLength(1)
})

it('follows its picture while the note changes on another device', async () => {
  const { sync, drag, key, keep, text } = await open()
  await key('l')
  await drag([10, 10], [100, 10])
  sync('New\n\nBefore\n\n![[cat.png]]\n\nAfter')
  await settled()
  await keep()
  expect(text()).toBe('New\n\nBefore\n\n![[./cat-edited.png]]\n\nAfter')
})

it.each([
  // Another device moved the picture, or described it.
  ['![[cat.png]]', '![[Trips/cat.png]]', '![[./cat-edited.png]]'],
  ['![](cat.png)', '![A cat](cat.png)', '![A cat](cat-edited.png)'],
])('saves a picture whose link changed from %s to %s', async (before, now, after) => {
  const { sync, update, drag, edit, key, keep, text } = await open(before)
  await edit(before)
  await key('l')
  await drag([10, 10], [100, 10])
  const path = now.includes('Trips') ? 'Trips/cat.png' : 'cat.png'
  update({ entries: [{ ...entry('cat.png'), path }, entry('cat-edited.png')] })
  sync(now)
  await settled()
  await keep()
  expect(text()).toBe(after)
})

it('stores the edited copy once when its picture is gone from the note', async () => {
  const { sync, drag, key, press, onUpload, text } = await open('![[cat.png]]')
  await key('l')
  await drag([10, 10], [100, 10])
  sync('![[cat-edited.png]]')
  await settled()
  for (let i = 0; i < 2; i++) {
    await press('Done')
    await vi.waitUntil(() => document.querySelector('.is-picture [role=alert]'))
  }
  expect(document.querySelector('.is-picture [role=alert]')!.textContent).toContain('is saved as')
  expect(onUpload).toHaveBeenCalledOnce()
  expect(text()).toBe('![[cat-edited.png]]')
})

it('saves into the note that was left, at the link that was edited', async () => {
  const text = '![[cat.png]]\n\n![[cat.png]]\n\n![[cat.png]]'
  const { key, drag, edit, view, closed } = await open(text)
  await key('Escape')
  await edit('![[cat.png]]', 1)
  await key('l')
  await drag([10, 10], [100, 10])
  view.destroy()
  await vi.waitUntil(closed)
  expect(closed()).toBe('![[cat.png]]\n\n![[./cat-edited.png]]\n\n![[cat.png]]')
})

it('opens again with everything that was drawn when it can not be saved', async () => {
  const { key, drag, press, editor, keep, onUpload, text } = await open()
  onUpload.mockRejectedValueOnce(new Error('The disk is full'))
  await key('l')
  await drag([10, 10], [100, 10])
  await press('Done')
  await vi.waitUntil(() => document.querySelector('.is-picture [role=alert]'))
  expect(document.querySelector('.is-picture [role=alert]')!.textContent).toBe('The disk is full')
  expect(editor()!.inert).toBe(false)
  expect((await keep()).objects).toHaveLength(1)
  expect(text()).toBe('Before\n\n![[./cat-edited.png]]\n\nAfter')
})

it('opens the picture where it is once the editor has loaded', async () => {
  const { view, key, editor, isOpen } = await open()
  await key('Escape')
  const opening = editPicture(view, { from: 8, to: 20 })
  view.dispatch({ changes: { from: 0, insert: 'New\n\n' } })
  await opening
  expect(isOpen()).toBe(true)
  expect(editor()!.closest('.folio-rendered')).not.toBeNull()
})

it('opens nothing in a note that was left while the editor loaded', async () => {
  const { view, key, onError } = await open()
  await key('Escape')
  const revoke = vi.spyOn(URL, 'revokeObjectURL'),
    listen = vi.spyOn(window, 'addEventListener')
  onTestFinished(() => void vi.restoreAllMocks())
  const opening = editPicture(view, { from: 8, to: 20 })
  view.destroy()
  await opening
  expect(revoke).toHaveBeenCalledOnce()
  expect(listen.mock.calls.filter(([type]) => type === 'beforeunload')).toEqual([])
  expect(onError).not.toHaveBeenCalled()
})

it('says why a picture can not be edited', async () => {
  const { edit, editor, onError, key } = await open('![[cat.png]]\n\n![[lost.png]]')
  await key('Escape')
  await edit('![[lost.png]]')
  expect(editor()).toBeNull()
  expect(onError).toHaveBeenCalledWith('Only PNG, JPEG and WebP pictures stored in the vault can be edited.')
})

const typeIn = async (field: HTMLInputElement, text: string) => {
  field.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await pause()
}

it('saves the picture in the width that was typed, unless with Escape', async () => {
  const { key, press, keep } = await open()
  await key('c')
  const field = document.querySelector<HTMLInputElement>('.picture-width input')!
  await typeIn(field, '300')
  await key('Escape')
  expect(field.value).toBe('600')
  await typeIn(field, '200')
  await key('Enter')
  await typeIn(field, '100')
  await key('Enter')
  expect(field.value).toBe('100')
  // Each is one step.
  await press('Undo')
  expect(field.value).toBe('200')
  expect((await keep()).layout.width).toBe(200)
})

const field = () => document.querySelector<HTMLInputElement>('.picture-code')!
const typeCode = (code: string) => typeIn(field(), code)
const lastOnes = () =>
  [...document.querySelectorAll('[aria-label="Last colors"] button')].map((one) => one.ariaLabel)

it('draws in a color that was typed, and offers it again in the next picture', async () => {
  onTestFinished(() => localStorage.clear())
  const { drag, key, press, keep, button } = await open()
  await key('l')
  await press('Own color')
  await typeCode('1D7874')
  // Whoever draws is done with the colors.
  await drag([10, 10], [100, 10])
  expect(field()).toBeNull()
  expect(button('Own color').ariaPressed).toBe('true')
  // Three digits count once the field is left, unless with Escape.
  await press('Own color')
  await typeCode('#abc')
  await key('Escape')
  expect(field().value).toBe('#1d7874')
  await typeCode('#abc')
  await drag([10, 50], [100, 50])
  expect((await keep()).objects).toMatchObject([{ stroke: '#1d7874' }, { stroke: '#aabbcc' }])
  const next = await open()
  await next.press('Own color')
  expect(lastOnes()).toEqual(['#aabbcc', '#1d7874'])
  await next.key('Escape')
  expect(next.isOpen()).toBe(true)
})

it('shows the color of a selected mark, and changes it in one step', async () => {
  onTestFinished(() => localStorage.clear())
  const rect = { type: 'Rect', originX: 'left', originY: 'top', width: 100, height: 100, top: 100 }
  const mark = { ...rect, strokeWidth: 10, fill: '#ef7a45' }
  const edits = {
    objects: [
      { ...mark, left: 100, stroke: '#ef7a45' },
      { ...mark, left: 300, stroke: '#2f7fe0' },
    ],
    layout: { turn: 0, mirror: false },
  }
  const { view, drag, key, press, button, keep } = await open(undefined, { edits })
  await key('v')
  await drag([350, 150], [350, 150])
  expect(button('Blue').ariaPressed).toBe('true')
  await drag([150, 150], [150, 150])
  expect(button('Own color').ariaPressed).toBe('true')
  await press('Own color')
  expect(lastOnes()).toEqual(['#ef7a45'])
  // The arrows change it a little each time, and that is a step once the key goes up.
  const hue = document.querySelector<HTMLElement>('[role=slider][aria-label=Hue]')!
  hue.focus()
  for (const type of ['keydown', 'keydown', 'keyup'])
    hue.dispatchEvent(new KeyboardEvent(type, { keyCode: 39, bubbles: true, cancelable: true }))
  await pause()
  expect(field().value).not.toBe('#ef7a45')
  await press('Undo')
  expect(button('Undo').disabled).toBe(true)
  await press('Redo')
  const changed = field().value
  // Closing it changes nothing else.
  await key('Escape')
  expect(view.dom.contains(document.activeElement)).toBe(true)
  expect((await keep()).objects).toMatchObject([{ stroke: changed }, { stroke: '#2f7fe0' }])
})

it('takes a color from the picture', async () => {
  onTestFinished(() => localStorage.clear())
  const { getImageData } = results
  onTestFinished(() => void (results.getImageData = getImageData))
  const { drag, key, press, button, keep, isOpen } = await open()
  await key('l')
  await press('Own color')
  await press('Take a color')
  expect(field()).toBeNull()
  // Escape only ends that.
  await key('Escape')
  expect(document.querySelector('.picture-pipette, .picture-glass')).toBeNull()
  expect(isOpen()).toBe(true)
  await key('i')
  results.getImageData = { data: [239, 122, 5, 255] }
  const layer = document.querySelector('.picture-pipette')!
  for (const type of ['pointerdown', 'pointerup'])
    layer.dispatchEvent(new MouseEvent(type, { clientX: 50, clientY: 50, bubbles: true }))
  await pause()
  expect(document.querySelector('.picture-pipette, .picture-glass')).toBeNull()
  expect(button('Own color').ariaPressed).toBe('true')
  await drag([10, 10], [100, 10])
  expect((await keep()).objects).toMatchObject([{ stroke: '#ef7a05' }])
})

const percent = () => document.querySelector('.picture-zoom')?.textContent ?? '100'
/** Waits until the picture stands still, which is a little after the number is right. */
async function zoomedTo(value: string) {
  await vi.waitUntil(() => percent() === value, { timeout: 2000 })
  await pause()
}
const hand = () => document.querySelector('.picture-hand')

it('zooms with the usual keys, and draws where the pointer is', async () => {
  const { key, drag, keep, press, button } = await open()
  await key('l')
  await key('+', { metaKey: true })
  await zoomedTo('200')
  // The middle half is in view: from 150 to 450, and from 100 to 300.
  await drag([100, 100], [200, 100])
  await key('ArrowRight')
  await drag([100, 200], [200, 200])
  await key('=')
  await zoomedTo('300')
  await key('-')
  await zoomedTo('200')
  await key('0', { ctrlKey: true })
  await zoomedTo('100')
  await drag([100, 300], [200, 300])
  await press('Zoom and move')
  expect(button('Zoom out').disabled).toBe(true)
  // The zoom is no edit.
  await press('Undo')
  const { objects } = await keep()
  expect(objects).toMatchObject([
    {
      path: [
        ['M', 200, 150],
        ['L', 250, 150],
      ],
    },
    {
      path: [
        ['M', 230, 200],
        ['L', 280, 200],
      ],
    },
  ])
})

it('goes back to the tool from before the zoom, which stays as it is', async () => {
  const { key, press, button, isOpen, drag, keep } = await open()
  await key('r')
  await key('z')
  expect(hand()).not.toBeNull()
  await press('Zoom in')
  await zoomedTo('200')
  await key('z')
  expect(button('Rectangle').ariaPressed).toBe('true')
  await key('z')
  await key('Escape')
  expect(isOpen()).toBe(true)
  expect(hand()).toBeNull()
  // The space bar is enough to move it.
  await key(' ')
  expect(hand()).not.toBeNull()
  window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' }))
  await pause()
  expect(hand()).toBeNull()
  await drag([0, 0], [100, 100])
  expect((await keep()).objects).toMatchObject([{ left: 150, top: 100, width: 50, height: 50 }])
})

it('shows all of the picture for the crop, and after it was turned', async () => {
  const { key, press } = await open()
  const width = () => document.querySelector<HTMLElement>('.picture-stage')!.style.width
  await key('+')
  await zoomedTo('200')
  await key('c')
  expect(percent()).toBe('100')
  await key('+')
  await key('p')
  expect(percent()).toBe('200')
  expect(width()).toBe('600px')
  await key('c')
  await press('Turn')
  await key('p')
  expect(percent()).toBe('100')
})

it('moves and zooms with two fingers, and forgets what the first one began', async () => {
  const place = { left: 300, top: 100, width: 100, height: 100, originX: 'left', originY: 'top' }
  const edits = {
    objects: [{ type: 'Rect', ...place, stroke: '#2f7fe0', fill: '#2f7fe0' }],
    layout: { turn: 0, mirror: false },
  }
  const { key, drag, keep, editor, button, press } = await open(undefined, { edits })
  const canvas = document.querySelector('.upper-canvas')!
  const touch = async (type: string, ...at: number[][]) => {
    const touches = at.map(([clientX, clientY], identifier) => ({
      identifier,
      clientX,
      clientY,
      target: canvas,
    }))
    const changedTouches = touches.length
      ? touches
      : [{ identifier: 0, clientX: 0, clientY: 0, target: canvas }]
    const event = new Event(type, { bubbles: true, cancelable: true })
    canvas.dispatchEvent(Object.assign(event, { touches, changedTouches }))
    await pause()
  }
  for (const tool of ['p', 'l', 't']) {
    await key(tool)
    await touch('touchstart', [10, 10])
    await touch('touchmove', [20, 20])
    await touch('touchstart', [0, 0], [100, 0])
    await touch('touchmove', [0, 0], [200, 0])
    await touch('touchend', [0, 0])
    await touch('touchmove', [50, 50])
    await touch('touchend')
    expect(percent()).toBe('200')
    await key('0')
    await zoomedTo('100')
  }
  expect(editor()!.querySelector('textarea')).toBeNull()
  // One finger moves a mark, and a second one brings it back.
  await key('v')
  const move = async () => {
    await touch('touchstart', [350, 150])
    await touch('touchmove', [380, 180])
  }
  await move()
  await touch('touchend')
  expect(button('Undo').disabled).toBe(false)
  await press('Undo')
  await move()
  await touch('touchstart', [380, 180], [480, 180])
  await touch('touchend')
  expect(button('Undo').disabled).toBe(true)
  await key('l')
  // Fabric.js waits for a while after a finger before it follows a mouse.
  await new Promise((resolve) => setTimeout(resolve, 450))
  await drag([10, 10], [100, 10])
  expect((await keep()).objects).toMatchObject([{ left: 300, top: 100 }, { type: 'Path' }])
})

it('keeps the end of a text in view while someone types', async () => {
  const { key, write, press, drag, keep } = await open()
  await key('+')
  await zoomedTo('200')
  // The right side of what is in view is at 450. The text begins just before it.
  await write('A label', 598, 200)
  await press('Line')
  await drag([600, 0], [500, 0])
  const objects = (await keep()).objects as { left: number; path?: number[][] }[]
  expect(objects[0].left).toBeLessThan(450)
  expect(objects[1].path![0][1]).toBeGreaterThan(455)
})

it('leaves the wheel to the page until the picture is larger', async () => {
  const { editor, key, drag, keep } = await open()
  const wheel = (init: WheelEventInit) => {
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init })
    editor()!.querySelector('.upper-canvas')!.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(wheel({ deltaY: 50 })).toBe(false)
  expect(wheel({ deltaY: -50, ctrlKey: true })).toBe(true)
  await pause()
  expect(Number(percent())).toBeGreaterThan(100)
  expect(wheel({ deltaY: 50 })).toBe(true)
  await key('0')
  await zoomedTo('100')
  await key('+')
  await zoomedTo('200')
  // The left upper corner is at 150 and 100. With Shift the wheel goes sideways, whether or not
  // the browser has turned it already.
  wheel({ deltaY: 60, shiftKey: true })
  wheel({ deltaX: 40, shiftKey: true })
  wheel({ deltaX: -20, deltaY: 10 })
  await key('l')
  await drag([0, 0], [100, 0])
  expect((await keep()).objects).toMatchObject([
    {
      path: [
        ['M', 190, 105],
        ['L', 240, 105],
      ],
    },
  ])
})
