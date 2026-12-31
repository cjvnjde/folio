// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { DictionaryFiles } from '../api'
import type { OwnDictionaries } from '../spelling/ownDictionaries'
import { readDictionary } from '../spelling/readDictionary'
import { render, type } from '../ui/testing'
import { notify } from '../ui/Toasts'
import { Dictionaries } from './Dictionaries'

vi.mock('../spelling/readDictionary', () => ({ readDictionary: vi.fn() }))
vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))

const files: DictionaryFiles = { rules: 'SET UTF-8', words: '1\nMinze' }
let list = [{ id: 'fi', name: 'Finnish' }]
let update = () => {}
const change = (next: typeof list) => {
  list = next
  update()
}
const add = vi.fn(async (name: string) => {
  const added = { id: name.toLowerCase().slice(0, 2), name }
  change([...list, added])
  return added
})
const own = {
  files: async () => files,
  add,
  remove: async (id: string) => change(list.filter((other) => other.id !== id)),
} as unknown as OwnDictionaries
const onAdded = vi.fn()

function Page() {
  const shown = useSyncExternalStore(
    (listener) => {
      update = listener
      return () => {}
    },
    () => list,
  )
  return <Dictionaries own={own} list={shown} onAdded={onAdded} />
}
function open() {
  const { host } = render(<Page />)
  const choose = () => {
    const input = host.querySelector<HTMLInputElement>('[type=file]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([], 'de.dic')] })
    return act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
  }
  const names = () => Array.from(host.querySelectorAll('li'), (row) => row.textContent)
  return { host, choose, names }
}
beforeEach(() => {
  list = [{ id: 'fi', name: 'Finnish' }]
  vi.clearAllMocks()
})

it('adds a dictionary under the name that the owner agrees to', async () => {
  vi.mocked(readDictionary).mockResolvedValue({ name: 'German', files })
  const { host, choose, names } = open()
  await choose()
  const field = host.querySelector<HTMLInputElement>('form input')!
  expect(field.value).toBe('German')
  type(field, ' Deutsch ')
  await act(async () => host.querySelector('form')!.requestSubmit())
  expect(add).toHaveBeenCalledWith('Deutsch', files)
  expect(onAdded).toHaveBeenCalledWith('de')
  expect(names()).toEqual(['Finnish', 'Deutsch'])
  expect(host.querySelector('form')).toBeNull()
})

it('tells what is wrong with the files, until others are chosen', async () => {
  const { host, choose } = open()
  vi.mocked(readDictionary).mockRejectedValueOnce(new Error('Choose the two files.'))
  await choose()
  expect(host.querySelector('[role=alert]')!.textContent).toBe('Choose the two files.')
  vi.mocked(readDictionary).mockResolvedValue({ name: '', files })
  await choose()
  expect(host.querySelector('[role=alert]')).toBeNull()
  expect(host.querySelector<HTMLInputElement>('form input')!.value).toBe('')
})

it('removes one, and brings it back with Undo', async () => {
  const { host, names } = open()
  const remove = host.querySelector<HTMLElement>('[aria-label="Remove Finnish"]')!
  remove.focus()
  await act(async () => remove.click())
  expect(names()).toEqual([])
  expect(document.activeElement!.textContent).toBe('Upload')
  const [message, undo] = vi.mocked(notify).mock.calls[0]
  expect(message).toBe('Finnish removed')
  await act(async () => undo!())
  expect(add).toHaveBeenCalledWith('Finnish', files)
  expect(names()).toEqual(['Finnish'])
})

it('leaves out a dictionary with Escape, without closing the settings', async () => {
  vi.mocked(readDictionary).mockResolvedValue({ name: 'German', files })
  const { host, choose, names } = open()
  await choose()
  const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
  await act(async () => void host.querySelector('form input')!.dispatchEvent(key))
  // What isn't taken here closes the dialog in the browser.
  expect(key.defaultPrevented).toBe(true)
  expect(host.querySelector('form')).toBeNull()
  expect(document.activeElement!.textContent).toBe('Upload')
  expect(names()).toEqual(['Finnish'])
})
