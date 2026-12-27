// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestImage, type Entry } from '../api'
import type { Painter } from '../icons/usePainting'
import type { Vault } from '../sync/types'
import { render, type } from '../ui/testing'
import PageTitle from './PageTitle'

// Only the button, which chooses one icon or takes it away, and what it knows about painting.
const picker = vi.hoisted(() => ({ painter: {} as Painter }))
vi.mock('../icons/IconPicker', () => ({
  IconPicker: ({
    icon,
    busy,
    select,
    painter,
  }: {
    icon: string
    busy: boolean
    select: (icon: string) => void
    painter: Painter
  }) => {
    picker.painter = painter
    return (
      <button
        className={icon ? 'page-icon' : 'add-icon'}
        disabled={busy}
        onClick={() => select(icon ? '' : '🚀')}
      />
    )
  },
}))
vi.mock('../api', async (original) => ({ ...(await original<object>()), requestImage: vi.fn() }))

const move = vi.fn<Vault['move']>(async () => {})
const onError = vi.fn()
const note = (id: string, path: string): Entry => ({ id, path, kind: 'note', revision: 1, size: 1, hash: '' })

function page(entry: Entry) {
  const vault = { entries: [entry], move } as unknown as Vault
  return (
    <PageTitle
      key={entry.id}
      entry={entry}
      fresh={false}
      vault={vault}
      uploadLimit={1}
      inputRef={{ current: null }}
      focusEditor={() => {}}
      onTitled={() => {}}
      addProperties={() => {}}
      onError={onError}
      ai={{ suggest: true, imageModel: 'painter' }}
    />
  )
}
const field = (host: HTMLElement) => host.querySelector<HTMLInputElement>('[aria-label="Note title"]')!

beforeEach(() => {
  vi.useFakeTimers()
  move.mockReset().mockResolvedValue()
  onError.mockReset()
})
afterEach(() => vi.useRealTimers())

it('saves a title after a pause in typing', async () => {
  const { host, rerender, unmount } = render(page(note('a', 'Plans/🚀 Old.md')))
  type(field(host), 'New')
  expect(move).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(750))
  expect(move.mock.calls).toEqual([['a', 'Plans/🚀 New.md']])
  rerender(page(note('a', 'Plans/🚀 New.md')))
  unmount()
  expect(move).toHaveBeenCalledTimes(1)
})

it('saves what was just typed when another page takes its place', async () => {
  const { host, rerender, unmount } = render(page(note('a', 'Old.md')))
  type(field(host), 'New')
  rerender(page(note('b', 'Other.md')))
  await act(() => vi.runAllTimersAsync())
  expect(move.mock.calls).toEqual([['a', 'New.md']])
  unmount()
})

it('takes over a new name from somewhere else', async () => {
  const { host, rerender, unmount } = render(page(note('a', 'Old.md')))
  type(field(host), 'New')
  await act(() => vi.advanceTimersByTimeAsync(750))
  rerender(page(note('a', 'New.md')))
  rerender(page(note('a', 'Renamed elsewhere.md')))
  expect(field(host).value).toBe('Renamed elsewhere')
  await act(() => vi.runAllTimersAsync())
  unmount()
  expect(move.mock.calls).toEqual([['a', 'New.md']])
})

it('keeps what is typed while a rename arrives', async () => {
  const { host, rerender, unmount } = render(page(note('a', 'Old.md')))
  type(field(host), 'Newer')
  rerender(page(note('a', 'Renamed elsewhere.md')))
  expect(field(host).value).toBe('Newer')
  // Back to the old name, while the one before is still on its way.
  await act(() => vi.advanceTimersByTimeAsync(750))
  type(field(host), 'Renamed elsewhere')
  rerender(page(note('a', 'Newer.md')))
  expect(field(host).value).toBe('Renamed elsewhere')
  await act(() => vi.advanceTimersByTimeAsync(750))
  expect(move.mock.calls).toEqual([
    ['a', 'Newer.md'],
    ['a', 'Renamed elsewhere.md'],
  ])
  unmount()
})

it('says so when the title of a page that is gone could not be saved', async () => {
  const { host, unmount } = render(page(note('a', 'Old.md')))
  type(field(host), 'a/b')
  unmount()
  await vi.runAllTimersAsync()
  expect(move).not.toHaveBeenCalled()
  expect(onError.mock.calls).toEqual([['Enter a name without slashes.']])
})

const escape = (host: HTMLElement) =>
  act(
    async () =>
      void field(host).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      ),
  )

it('forgets the draft after Escape', async () => {
  const { host, unmount } = render(page(note('a', 'Old.md')))
  type(field(host), 'New')
  await escape(host)
  expect(field(host).value).toBe('Old')
  unmount()
  expect(move).not.toHaveBeenCalled()
})

it('goes back to the title from before with Escape, also after a pause', async () => {
  const { host, rerender, unmount } = render(page(note('a', 'Old.md')))
  act(() => field(host).focus())
  type(field(host), 'New')
  await act(() => vi.advanceTimersByTimeAsync(750))
  rerender(page(note('a', 'New.md')))
  await escape(host)
  rerender(page(note('a', 'Old.md')))
  // The same while the new name is still on its way.
  let arrived = () => {}
  move.mockReturnValueOnce(new Promise<void>((resolve) => (arrived = resolve)))
  type(field(host), 'Newer')
  await act(() => vi.advanceTimersByTimeAsync(750))
  await escape(host)
  expect(field(host).value).toBe('Old')
  await act(async () => arrived())
  unmount()
  expect(move.mock.calls.map(([, path]) => path)).toEqual(['New.md', 'Old.md', 'Newer.md', 'Old.md'])
})

it('has the focus on the button for the icon after the icon changed', async () => {
  const { host, rerender, unmount } = render(page(note('a', 'Plan.md')))
  move.mockImplementation(async (_, path) => rerender(page(note('a', path))))
  for (const [from, to] of [
    ['add-icon', 'page-icon'],
    ['page-icon', 'add-icon'],
  ]) {
    const button = host.querySelector<HTMLElement>('.' + from)!
    button.focus()
    await act(async () => button.click())
    expect(document.activeElement?.className).toBe(to)
  }
  expect(move.mock.calls.map(([, path]) => path)).toEqual(['🚀 Plan.md', 'Plan.md'])
  unmount()
})

it('tells what became of a painted icon, also after the note got another one or was left', async () => {
  const fail: ((error: Error) => void)[] = []
  vi.mocked(requestImage).mockImplementation(() => new Promise((_, reject) => fail.push(reject)))
  const { rerender, unmount } = render(page(note('a', 'Plan.md')))
  await act(async () => void picker.painter.paint!('a kite'))
  rerender(page(note('a', '🚀 Plan.md')))
  expect(picker.painter.painting).toEqual({ description: 'a kite' })
  await act(async () => fail[0](new Error('The provider is busy.')))
  expect(picker.painter.painting).toEqual({ description: 'a kite', error: 'The provider is busy.' })
  expect(onError).not.toHaveBeenCalled()

  await act(async () => void picker.painter.paint!('a boat'))
  unmount()
  await act(async () => fail[1](new Error('The provider is busy.')))
  expect(onError.mock.calls).toEqual([['There is no icon of “a boat”. The provider is busy.']])
})
