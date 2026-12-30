// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { requestImage, type Entry } from '../api'
import { render } from '../ui/testing'
import { ownIconFolder } from '../vault/paths'
import type { EmojiPicker } from './EmojiPicker'
import { IconPicker } from './IconPicker'
import { usePainting } from './usePainting'

type Shown = Parameters<typeof EmojiPicker>[0]
const list = vi.hoisted(() => ({ shown: undefined as unknown }))
vi.mock('./EmojiPicker', () => ({
  EmojiPicker: (props: Shown) => {
    list.shown = props
    return null
  },
}))
const shown = () => list.shown as Shown

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  requestImage: vi.fn(),
}))
const size = vi.hoisted(() => ({ width: 192, height: 192 }))
vi.mock('./pageIcons', async (original) => ({
  ...(await original<typeof import('./pageIcons')>()),
  cutOut: async (picture: Blob) => picture,
  openPicture: async () => {
    const picture = new Image()
    Object.defineProperties(picture, {
      naturalWidth: { value: size.width },
      naturalHeight: { value: size.height },
    })
    return picture
  },
  iconFile: async (_: unknown, name: string) => new File(['png'], `${name}.png`),
}))

beforeEach(() => {
  Object.assign(size, { width: 192, height: 192 })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async () => new Response('png'))
  HTMLCanvasElement.prototype.getContext = (() =>
    ({ drawImage() {}, translate() {}, rotate() {}, scale() {} }) as unknown) as never
})

const own = (id: string, name = id) =>
  ({ id, kind: 'asset', path: `${ownIconFolder}/${name}.png`, hash: id }) as Entry

async function open(entries: Entry[] = []) {
  const select = vi.fn(),
    onError = vi.fn()
  const vault = {
    entries,
    upload: vi.fn(async (file: File, _: string) => own('new', file.name)),
    trash: vi.fn(async (_: string) => {}),
    assetURL: async (id: string) => `data:,${id}`,
    online: true,
  }
  function Picker() {
    const painter = usePainting(vault, 'painter', onError)
    return <IconPicker icon="" uploadLimit={1000} {...{ select, vault, onError, painter }} />
  }
  const { host } = render(
    <main>
      <Picker />
    </main>,
  )
  await act(async () => host.querySelector<HTMLElement>('[aria-label="Add icon"]')!.click())
  const button = (name: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.icon-picker button')].find(
      (one) => one.ariaLabel === name || one.textContent === name,
    )
  const click = (name: string) => act(async () => button(name)!.click())
  const take = (name: string) =>
    act(async () => {
      const field = document.querySelector<HTMLInputElement>('.icon-picker input[type="file"]')!
      Object.defineProperty(field, 'files', { value: [new File(['x'], name)], configurable: true })
      Object.defineProperty(field, 'value', { value: '', writable: true, configurable: true })
      field.dispatchEvent(new Event('change', { bubbles: true }))
    })
  return { select, vault, button, click, take }
}

it('keeps an uploaded picture and gives it to the note', async () => {
  const { select, vault, take } = await open()
  await take('My cat.jpeg')
  expect(vault.upload.mock.calls.map(([file, folder]) => [file.name, folder])).toEqual([
    ['My cat.png', ownIconFolder],
  ])
  expect(select).toHaveBeenCalledExactlyOnceWith(own('new', 'My cat.png'))
})

it('lets the owner choose the part of a picture that is not square', async () => {
  Object.assign(size, { width: 400, height: 200 })
  const { select, vault, take, click, button } = await open()
  await take('Beach.png')
  expect(vault.upload).not.toHaveBeenCalled()
  expect(document.querySelector('.crop-frame')).not.toBeNull()
  // There is nothing to delete yet.
  expect(button('Delete from your icons')).toBeUndefined()
  await click('Use icon')
  expect(vault.upload.mock.calls[0][0].name).toBe('Beach.png')
  expect(select).toHaveBeenCalledOnce()
})

it('edits an icon of the owner, and leaves the one before', async () => {
  const { select, vault, click } = await open([own('cat', 'My cat')])
  const edit = () => act(async () => shown().edit!(shown().own![0]))
  await edit()
  // Nothing changed, so it is the same one.
  await click('Use icon')
  expect(select).toHaveBeenLastCalledWith(own('cat', 'My cat'))
  expect(vault.upload).not.toHaveBeenCalled()

  await act(async () => document.querySelector<HTMLElement>('[aria-label="Add icon"]')!.click())
  await edit()
  await click('Mirror')
  await click('Use icon')
  expect(vault.upload.mock.calls[0][0].name).toBe('My cat.png')
  expect(vault.trash).not.toHaveBeenCalled()
})

it('deletes an icon that no note has', async () => {
  const note = { id: 'n', kind: 'note', path: 'Porto.md' } as Entry
  const used = { ...own('dog'), id: 'copy', path: 'assets/page-icons/n.png' }
  const { vault, click, button } = await open([own('cat'), own('dog'), used, note])
  const edit = (name: string) =>
    act(async () => shown().edit!(shown().own!.find((one) => one.name === name)!))
  await edit('dog')
  expect(button('Delete from your icons')).toMatchObject({
    disabled: true,
    title: 'Can’t be deleted: “Porto” has it',
  })
  await click('Back to all icons')
  await edit('cat')
  await click('Delete from your icons')
  expect(vault.trash.mock.calls).toEqual([['cat']])
  expect(document.querySelector('.crop-frame')).toBeNull()
})

it('paints an icon that the owner can choose then', async () => {
  const { select, vault } = await open()
  vi.mocked(requestImage).mockRejectedValueOnce(new Error('The provider is busy.'))
  await act(() => shown().paint!('a kite'))
  expect(shown().painting).toEqual({ description: 'a kite', error: 'The provider is busy.' })

  vi.mocked(requestImage).mockResolvedValueOnce(new Blob(['png']))
  await act(() => shown().paint!('a kite'))
  expect(vi.mocked(requestImage).mock.lastCall![0]).toMatchObject({
    model: 'painter',
    prompt: expect.stringContaining('a kite'),
  })
  expect(shown().painting).toBeUndefined()
  expect(vault.upload.mock.calls[0][0].name).toBe('a kite.png')
  expect(select).not.toHaveBeenCalled()
})
