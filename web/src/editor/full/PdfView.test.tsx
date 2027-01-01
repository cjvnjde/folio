// @vitest-environment jsdom
import '../testing/testDom'
import { act } from 'react'
import { EditorView } from '@codemirror/view'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { type } from '../../ui/testing'
import { coverOf, setFullBar } from '../parts/fullView'
import { workspace, type Workspace } from '../text/presentation'
import { openFile } from './openFile'

// The viewer needs a real page, so here is only what the view asks it for.
const viewer = vi.hoisted(() => ({
  papers: [] as { find: ReturnType<typeof vi.fn> }[],
  waiting: [] as (() => void)[],
}))
vi.mock('./paper', () => ({
  openPaper: async () => {
    await new Promise<void>((done) => viewer.waiting.push(done))
    const nothing = () => {}
    const paper = { pages: 3, page: 1, go: nothing, mark: nothing, point: nothing, light: nothing }
    viewer.papers.push({ ...paper, find: vi.fn() })
    return viewer.papers.at(-1)
  },
}))
beforeEach(() => {
  viewer.papers = []
  viewer.waiting = []
})

async function open() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const entry: Entry = { kind: 'asset', id: 'paper', path: 'Paper.pdf', revision: 1, hash: '1', size: 9 }
  let props = { entries: [] as Entry[], assetURL: async (id: string) => id, comments: true }
  const bar = document.body.appendChild(document.createElement('div'))
  setFullBar(bar)
  const note = new EditorView({
    parent: document.body,
    extensions: workspace.of({ props: () => props } as unknown as Workspace),
  })
  await act(() => openFile(note, entry))
  onTestFinished(async () => {
    await act(() => coverOf(note)!.leave())
    note.destroy()
    act(() => setFullBar(null))
    bar.remove()
  })
  const page = coverOf(note)!
  return {
    page,
    search: () => bar.querySelector('input')!,
    /** The PDF is there, or its new content. */
    ready: async (count = 1) => {
      await vi.waitFor(() => act(async () => expect(viewer.waiting).toHaveLength(count)))
      await act(async () => viewer.waiting[count - 1]())
      await vi.waitFor(() => act(async () => expect(viewer.papers).toHaveLength(count)))
      return viewer.papers[count - 1].find
    },
    replace: () => {
      props = { ...props, entries: [{ ...entry, revision: 2, hash: '2' }] }
      return act(async () => page.changed())
    },
  }
}

it('looks for what was typed while the PDF was loading, and again in its new content', async () => {
  const { page, search, ready, replace } = await open()
  act(() => page.find!())
  await act(async () => type(search(), 'rain'))
  expect(await ready()).toHaveBeenCalledExactlyOnceWith('rain')
  expect(document.activeElement).toBe(search())
  await replace()
  expect(await ready(2)).toHaveBeenCalledExactlyOnceWith('rain')
  expect(search().value).toBe('rain')
})

it('looks once for the words that it opens with', async () => {
  const { page, search, ready } = await open()
  act(() => page.show({ page: 2, find: 'rain' }))
  expect(await ready()).toHaveBeenCalledExactlyOnceWith('rain')
  expect(search().value).toBe('rain')
})

it('leaves the keyboard to the chat when the PDF gets new content', async () => {
  const { page, ready, replace } = await open()
  await ready()
  expect(page.element.contains(document.activeElement)).toBe(true)
  const chat = document.body.appendChild(document.createElement('textarea'))
  onTestFinished(() => chat.remove())
  chat.focus()
  await replace()
  await ready(2)
  expect(document.activeElement).toBe(chat)
})
