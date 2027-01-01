// @vitest-environment jsdom
import { act, Fragment, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { render } from '../ui/testing'
import { timing } from '../ui/motion'
import { organize, rowsIn, type Tree } from './tree'
import { useFolding } from './useFolding'

const entry = (path: string, kind: Entry['kind'] = 'folder'): Entry => ({
  id: path,
  path,
  kind,
  hash: '',
  revision: 1,
  size: 0,
})
const entries = [entry('A'), entry('A/B'), entry('A/B/one.md', 'note'), entry('two.md', 'note')]
const tree = organize(entries, '')

// What moves, and to which height.
const moves: [part: string, from: string, to: string][] = []

function Host({ tree, open, scrolled = false }: { tree: Tree; open: string[]; scrolled?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const jumped = useRef(false)
  jumped.current = scrolled
  // As in the file tree, the set stays the same while nothing changes.
  const kept = useRef(new Set(open))
  if ([...kept.current].join() !== open.join()) kept.current = new Set(open)
  const expanded = kept.current
  const going = useFolding(root, tree, expanded, jumped)
  const draw = (folder: string) =>
    [...(tree.children.get(folder) ?? [])]
      .filter((one) => rowsIn(tree, folder).includes(one) || going.rows.has(one.id))
      .map(({ id, path }) => (
        <Fragment key={id}>
          <div data-entry={id} />
          {(expanded.has(id) || going.folders.has(id)) && <div data-folder={id}>{draw(path)}</div>}
        </Fragment>
      ))
  return <div ref={root}>{draw('')}</div>
}
const parts = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>('[data-folder]')].map((part) => part.dataset.folder)

let still = false
beforeEach(() => {
  still = false
  moves.length = 0
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: still }))
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100)
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    const { entry, folder } = this.dataset
    moves.push([entry ?? `in ${folder}`, ...(frames.map(({ height }) => height) as [string, string])])
    return { playState: 'finished', cancel() {} } as unknown as Animation
  }
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
function show(open: string[], start = tree) {
  const { host, rerender } = render(<Host tree={start} open={open} />)
  act(() => void vi.advanceTimersByTime(50))
  return { host, rerender }
}

it('opens and closes a folder in motion, and draws its contents until they are gone', () => {
  const { host, rerender } = show([])
  rerender(<Host tree={tree} open={['A', 'A/B']} />)
  // What is in a folder comes along with it.
  expect(moves).toEqual([['in A', '0px', '100px']])
  moves.length = 0
  rerender(<Host tree={tree} open={['A/B']} />)
  expect(moves).toEqual([['in A', '100px', '0px']])
  expect(parts(host)).toEqual(['A', 'A/B'])
  act(() => void vi.advanceTimersByTime(timing.duration))
  expect(parts(host)).toEqual([])
})

it('folds what is hidden, and brings it back in the same way', () => {
  const { host, rerender } = show(['A'])
  const without = organize(entries, '', { choices: new Map([['A', true]]) })
  rerender(<Host tree={without} open={['A']} />)
  expect(moves).toEqual([
    ['A', '100px', '0px'],
    ['in A', '100px', '0px'],
  ])
  act(() => void vi.advanceTimersByTime(timing.duration))
  expect(host.querySelector('[data-entry="A"]')).toBeNull()
  moves.length = 0
  rerender(<Host tree={tree} open={['A']} />)
  expect(moves).toEqual([
    ['A', '0px', '100px'],
    ['in A', '0px', '100px'],
  ])
})

it('unfolds a temporary hidden branch for the active note and folds it away on leave', () => {
  const choices = new Map([['A', true]])
  const hidden = organize(entries, '', { choices })
  const active = organize(entries, '', { choices, active: 'A/B/one.md' })
  const { host, rerender } = show(['A', 'A/B'], hidden)
  expect(host.querySelector('[data-entry="A"]')).toBeNull()
  rerender(<Host tree={active} open={['A', 'A/B']} />)
  expect(moves).toEqual([
    ['A', '0px', '100px'],
    ['in A', '0px', '100px'],
  ])
  moves.length = 0
  rerender(<Host tree={hidden} open={['A', 'A/B']} />)
  expect(moves).toEqual([
    ['A', '100px', '0px'],
    ['in A', '100px', '0px'],
  ])
  act(() => void vi.advanceTimersByTime(timing.duration))
  expect(host.querySelector('[data-entry="A"]')).toBeNull()
})

it('moves nothing while the app starts, after a jump or for a new file', () => {
  const { host, rerender } = render(<Host tree={tree} open={[]} />)
  rerender(<Host tree={tree} open={['A']} />)
  act(() => void vi.advanceTimersByTime(50))
  rerender(<Host tree={tree} open={['A', 'A/B']} scrolled />)
  rerender(<Host tree={organize([...entries, entry('new.md', 'note')], '')} open={['A', 'A/B']} />)
  expect(host.querySelector('[data-entry="new.md"]')).not.toBeNull()
  expect(moves).toEqual([])
})

it('is instant for someone who asked for less motion', () => {
  still = true
  const { host, rerender } = show(['A'])
  rerender(<Host tree={tree} open={[]} />)
  expect(parts(host)).toEqual([])
  expect(moves).toEqual([])
})
