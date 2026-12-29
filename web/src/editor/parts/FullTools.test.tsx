// @vitest-environment jsdom
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from '../../ui/testing'
import { FullTools } from './FullTools'
import { Cover, FullView, setFullBar, type FileProps } from './fullView'

Element.prototype.getAnimations = () => []
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    disconnect() {}
  },
)

/** The tools of a file over a note, in the header of the page. */
function open() {
  const bar = document.body.appendChild(document.createElement('div'))
  setFullBar(bar)
  const note = new EditorView({ parent: document.body })
  const page = new Cover(note, 'paper', 'PDF')
  render(
    <FullTools label="PDF tools" page={page}>
      <button>Zoom</button>
    </FullTools>,
  )
  onTestFinished(() => {
    act(() => setFullBar(null))
    note.destroy()
    document.body.replaceChildren()
  })
  const names = () => [...bar.querySelectorAll('button')].map((one) => one.ariaLabel ?? one.textContent)
  return { bar, page, names }
}

it('puts the tools into the header until the file is left', async () => {
  const { bar, page, names } = open()
  expect(names()).toEqual(['Zoom', 'Back to the note'])
  await act(async () => bar.querySelector<HTMLElement>('[aria-label="Back to the note"]')!.click())
  expect(names()).toEqual([])
  await vi.waitFor(() => expect(page.element.isConnected).toBe(false))
})

it('gives the keys of a button to the file', () => {
  const { bar, page } = open()
  const around = vi.fn()
  page.element.addEventListener('keydown', (event) => {
    around(event.key)
    event.preventDefault()
  })
  const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
  act(() => void bar.querySelector('button')!.dispatchEvent(event))
  expect(around.mock.calls).toEqual([['z']])
  expect(event.defaultPrevented).toBe(true)
})

it('can not be used while the file is being saved, and again if that fails', async () => {
  const { bar, page, names } = open()
  let fail = () => {}
  page.close = () => new Promise((_, reject) => (fail = () => reject(new Error('Too large'))))
  const left = page.leave()
  expect(bar.inert).toBe(true)
  fail()
  expect(await left).toBe(false)
  expect(bar.inert).toBe(false)
  expect(names()).toEqual(['Zoom', 'Back to the note'])
})

it('has no way back on a page of its own', () => {
  const bar = document.body.appendChild(document.createElement('div'))
  setFullBar(bar)
  const page = new FullView('paper', 'PDF', () => ({}) as FileProps)
  page.open((element) => document.body.append(element))
  render(
    <FullTools label="PDF tools" page={page}>
      <button>Zoom</button>
    </FullTools>,
  )
  expect(bar.textContent).toBe('Zoom')
  act(() => page.gone())
  expect(bar.childElementCount).toBe(0)
  act(() => setFullBar(null))
  document.body.replaceChildren()
})
