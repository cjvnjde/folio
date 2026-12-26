// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { afterEach, expect, it, vi } from 'vitest'
import { coverOf, editOpenFile, FullView, openFileNow } from './fullView'

// jsdom has no sizes. The view hears through this when its note is gone.
const resized = new Set<() => void>()
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(private readonly changed: () => void) {}
    observe() {
      resized.add(this.changed)
    }
    disconnect() {
      resized.delete(this.changed)
    }
  },
)
Element.prototype.getAnimations = () => []

afterEach(() => document.body.replaceChildren())

function open(id = 'paper') {
  const note = new EditorView({ parent: document.body })
  return { note, view: new FullView(note, id, 'PDF') }
}
const escape = (target: Element) => {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  target.dispatchEvent(event)
}

it('covers the note until it is left, and gives the keyboard back', async () => {
  const { note, view } = open()
  expect(coverOf(note)).toBe(view)
  expect(note.dom.inert).toBe(true)
  const focus = vi.spyOn(note, 'focus')
  escape(document.body)
  expect(openFileNow()).toEqual({ id: 'paper' })
  escape(view.element)
  await vi.waitUntil(() => view.signal.aborted)
  expect(coverOf(note)).toBeUndefined()
  expect(note.dom.inert).toBe(false)
  expect(view.element.isConnected).toBe(false)
  expect(focus).toHaveBeenCalled()
})

it('leaves Escape to what is open in it', () => {
  const { view } = open()
  const search = view.element.appendChild(document.createElement('input'))
  search.onkeydown = (event) => event.preventDefault()
  escape(search)
  expect(openFileNow()).toBeDefined()
})

it('stays when it cannot be saved', async () => {
  const { note, view } = open()
  view.close = vi.fn().mockRejectedValueOnce(new Error('Too large')).mockResolvedValue(undefined)
  expect(await view.leave()).toBe(false)
  expect(coverOf(note)).toBe(view)
  expect(view.element.inert).toBe(false)
  expect(note.dom.inert).toBe(true)
  expect(await view.leave()).toBe(true)
  expect(await view.leave()).toBe(false)
})

it('saves and goes when another note takes the place of its own', () => {
  const { note, view } = open()
  view.close = vi.fn(async () => {})
  resized.forEach((changed) => changed())
  expect(view.close).not.toHaveBeenCalled()
  note.dom.remove()
  resized.forEach((changed) => changed())
  expect(view.close).toHaveBeenCalledWith(true)
  expect(openFileNow()).toBeUndefined()
})

it('tells what the owner looks at, and how to change it', () => {
  const { view } = open()
  view.look({ page: 3 })
  const before = openFileNow()
  expect(before).toEqual({ id: 'paper', page: 3 })
  view.look({ page: 3 })
  expect(openFileNow()).toBe(before)
  view.edit = async () => {}
  expect(editOpenFile('paper')).toBe(view.edit)
  expect(editOpenFile('other')).toBeUndefined()
})
