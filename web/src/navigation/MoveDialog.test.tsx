// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { MoveDialog } from './MoveDialog'
import { organize } from './tree'

// jsdom has no modal dialogs.
vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: ReactNode }) => children }))
vi.mock('../ui/Select', () => ({
  Select: ({
    options,
    onChange,
  }: {
    options: (string | { value: string })[]
    onChange: (v: string) => void
  }) =>
    options.map((option) => {
      const value = typeof option === 'string' ? option : option.value
      return (
        <button key={value} type="button" data-folder={value} onClick={() => onChange(value)}>
          {value}
        </button>
      )
    }),
}))

const entry = (path: string): Entry => ({
  id: path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'folder',
  revision: 1,
  size: 1,
  hash: '',
})

it('moves all that are picked, and leaves out folders among them', async () => {
  const entries = ['Trips', 'Plans', 'Plans/Old', 'A.md', 'Plans/B.md'].map(entry)
  const [, plans, , a, b] = entries
  const move = vi.fn(async () => {})
  const onMoved = vi.fn()
  const { host } = render(
    <MoveDialog
      entries={[a, plans, b]}
      tree={organize(entries, '')}
      vault={{ move } as unknown as Vault}
      close={() => {}}
      onMoved={onMoved}
    />,
  )
  expect(host.querySelector('.fn-path')!.textContent).toBe('2 items')
  const folders = [...host.querySelectorAll<HTMLElement>('[data-folder]')]
  expect(folders.map((one) => one.dataset.folder)).toEqual(['', 'Trips'])
  act(() => folders[1].click())
  await act(async () => host.querySelector<HTMLElement>('[type="submit"]')!.click())
  expect(move.mock.calls).toEqual([
    ['A.md', 'Trips/A.md'],
    ['Plans', 'Trips/Plans'],
  ])
  expect(onMoved).toHaveBeenCalledExactlyOnceWith('Trips/A.md')
})
