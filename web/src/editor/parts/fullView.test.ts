// @vitest-environment jsdom
import { EditorView } from '@codemirror/view'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import {
  Cover,
  coverOf,
  editOpenFile,
  FullView,
  leaveOpenFile,
  openFileNow,
  quoteOpenFile,
  type FileProps,
} from './fullView'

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
  // An editor that hears about a size measures a moment later, when the page can be gone.
  onTestFinished(() => note.destroy())
  return { note, view: new Cover(note, id, 'PDF') }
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

it('goes to a place once the file is there', () => {
  const { view } = open()
  const goTo = vi.fn()
  view.show({ page: 2 })
  view.show({ page: 3 })
  view.shows(goTo)
  expect(goTo.mock.calls).toEqual([[{ page: 3 }]])
  view.show({ page: 4 })
  expect(goTo).toHaveBeenLastCalledWith({ page: 4 })
  // A new version of it is on its way.
  view.shows()
  view.show({ page: 5 })
  expect(goTo).toHaveBeenCalledTimes(2)
  view.shows(goTo)
  expect(goTo).toHaveBeenLastCalledWith({ page: 5 })
})

it('is there on a page of its own until that goes, and saves without it', () => {
  let props = {} as FileProps
  const page = new FullView('paper', 'PDF', () => props)
  page.open((element) => document.body.append(element))
  expect(page.isShown).toBe(true)
  expect(openFileNow()).toEqual({ id: 'paper' })
  page.quote = () => true
  expect(quoteOpenFile()).toBe(true)
  // There is no note to go back to.
  void leaveOpenFile()
  escape(page.element)
  expect(page.isShown).toBe(true)
  // Who writes in the chat beside it goes on there.
  expect(page.takesFocus).toBe(true)
  props = { ...props, onFilePassage() {} }
  expect(page.takesFocus).toBe(false)

  page.close = vi.fn().mockRejectedValue(new Error('Too large'))
  page.gone()
  expect(page.close).toHaveBeenCalledExactlyOnceWith(true)
  expect(page.element.isConnected).toBe(false)
  expect(page.signal.aborted).toBe(true)
  expect([openFileNow(), quoteOpenFile()]).toEqual([undefined, false])
})

it('takes the focus only from nothing and from itself', () => {
  const { view } = open()
  const inside = view.element.appendChild(document.createElement('main'))
  inside.tabIndex = -1
  const [cell, chat] = [view.element, document.body].map((place) =>
    place.appendChild(document.createElement('input')),
  )
  view.focus = () => inside.focus()
  for (const other of [cell, chat]) {
    other.focus()
    view.takeFocus()
    expect(document.activeElement).toBe(other)
  }
  // What had it is gone, such as a cell with its row.
  cell.focus()
  cell.remove()
  view.takeFocus()
  expect(document.activeElement).toBe(inside)
  view.element.focus()
  view.takeFocus()
  expect(document.activeElement).toBe(inside)
})

it('leaves the place to the file that has opened since', () => {
  const props = () => ({}) as FileProps
  const [first, second] = ['a', 'b'].map((id) => new FullView(id, 'PDF', props))
  first.open((element) => document.body.append(element))
  second.open((element) => document.body.append(element))
  first.gone()
  expect(openFileNow()).toEqual({ id: 'b' })
  second.gone()
})
