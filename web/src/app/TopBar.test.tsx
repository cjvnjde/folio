// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Document, Entry, Thread } from '../api'
import { EditorView } from '@codemirror/view'
import { Cover } from '../editor/parts/fullView'
import type { EditorRef } from '../editor/types'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import '../ui/testingDom'
import { TopBar } from './TopBar'
import type { Panels } from './usePanels'
import type { Screen } from './useScreen'

const note = (...statuses: Thread['status'][]): Document => ({
  id: 'plan',
  path: 'Work/Plan.md',
  kind: 'note',
  revision: 1,
  hash: '',
  size: 1,
  text: '',
  threads: statuses.map((status, i) => ({ id: `${i}`, status }) as Thread),
})
const showSide = vi.fn()

function bar(doc: Document, props: Partial<ComponentProps<typeof TopBar>> = {}, side: Panels['side'] = null) {
  const { host } = render(
    <TopBar
      item={doc}
      doc={doc}
      vault={{ entries: [doc] } as unknown as Vault}
      editor={{ current: null }}
      panels={{ tree: true, outline: false, side, showSide } as unknown as Panels}
      screen={{ small: false, touch: false } as Screen}
      source={false}
      spelling
      comments
      unsent={0}
      toggleSource={() => {}}
      reveal={() => {}}
      editTitle={() => {}}
      showHistory={() => {}}
      open={async () => true}
      openNote={() => {}}
      leaveNote={() => {}}
      {...props}
    />,
  )
  const buttons = [...host.querySelectorAll('button')]
  return { host, buttons, names: buttons.map((button) => button.ariaLabel ?? button.textContent) }
}

const place = ['Work', 'Plan', 'Note actions']

it('only says where the page is while the note needs nothing else', () => {
  expect(bar(note()).names).toEqual(place)
})

describe('with a chat beside the page', () => {
  const other = { ...note(), id: 'budget', path: 'Work/Budget.md' }
  const props = () => ({ notes: [note(), other], openNote: vi.fn(), leaveNote: vi.fn() })

  it('has all notes that were opened from it in a row, to go back to them or take them out', async () => {
    const { openNote, leaveNote, notes } = props()
    const { names, buttons, host } = bar(note(), { notes, openNote, leaveNote })
    expect(names).toEqual(['Plan', 'Note actions', 'Close Plan', 'Budget', 'Close Budget'])
    expect(host.querySelector('[aria-current]')!.textContent).toBe('Plan')
    await act(async () => buttons[3].click())
    expect(openNote).toHaveBeenCalledWith('budget')
    await act(async () => buttons[4].click())
    expect(leaveNote).toHaveBeenCalledWith('budget')
  })

  it('says where the page is as usual while only one is open', () => {
    expect(bar(note(), { ...props(), notes: [note()] }).names).toEqual(place)
    // The open page comes into the row a moment later.
    expect(bar(note(), { ...props(), notes: [other, { ...other, id: 'x' }] }).names).toEqual(place)
  })
})

it('has the tools for Markdown and the way back while Source is on', () => {
  const { names, buttons } = bar(note(), { source: true })
  expect(names).toEqual([...place, 'Text type', 'Alignment', 'Insert block', 'Switch to Live Preview'])
  expect(buttons.at(-1)!.ariaPressed).toBe('true')
})

it('counts the comments that are not resolved', async () => {
  const { names, buttons } = bar(note('open', 'resolved', 'detached'), { unsent: 1 })
  expect(names).toEqual([...place, 'Comments (3)'])
  await act(async () => buttons.at(-1)!.click())
  expect(showSide).toHaveBeenLastCalledWith('Comments')
})

it('keeps the button of an open panel, although the last comment is resolved', async () => {
  const { names, buttons } = bar(note('resolved'), {}, 'Comments')
  expect(names).toEqual([...place, 'Comments'])
  await act(async () => buttons.at(-1)!.click())
  expect(showSide).toHaveBeenLastCalledWith(null)
})

it('leaves resolved comments to the page menu, and has none without the assistant', () => {
  expect(bar(note('resolved')).names).toEqual(place)
  expect(bar(note('open'), { comments: false, unsent: 1 }).names).toEqual(place)
})

it('gives the focus back to the note when its button for the sidebar goes', () => {
  const focus = vi.fn()
  const showTree = vi.fn()
  const props = {
    editor: { current: { focus } } as unknown as EditorRef,
    panels: { tree: false, showTree } as unknown as Panels,
  }
  const open = (screen: Partial<Screen>) => {
    const { buttons } = bar(note(), { ...props, screen: screen as Screen })
    act(() => buttons[0].click())
  }
  open({ small: false, touch: false })
  expect(showTree.mock.calls).toEqual([[true]])
  expect(focus).toHaveBeenCalledTimes(1)
  // There it stays, or the keyboard of a tablet would come up.
  open({ small: true, touch: false })
  open({ small: false, touch: true })
  expect(focus).toHaveBeenCalledTimes(1)
})

it('names the file that covers the note, and has no tools of the note meanwhile', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  Element.prototype.getAnimations = () => []
  const view = new EditorView({ parent: document.body })
  const page = new Cover(view, 'map', 'Canvas')
  onTestFinished(() => {
    view.destroy()
    page.element.remove()
    vi.unstubAllGlobals()
  })
  const doc = note('open')
  const map = { id: 'map', path: 'assets/Weekend map.excalidraw', kind: 'asset' } as Entry
  const vault = { entries: [doc, map] } as unknown as Vault
  const { host, names, buttons } = bar(doc, { vault, source: true })
  expect(names).toEqual(place)
  expect(host.querySelector('.file-over')!.textContent).toBe('Weekend map')
  // The name of the note leads back to it.
  await act(async () => buttons[1].click())
  expect(page.element.classList.contains('is-leaving') || !page.element.isConnected).toBe(true)
  expect(host.querySelector('.file-over')).toBeNull()
  expect(host.querySelector('[aria-label="Comments (1)"]')).not.toBeNull()
})

it('shows note breadcrumbs before a fullscreen note chat and lets the note name return to it', async () => {
  const subject = { id: 'exit', path: 'English/Words/🚇 Exit 8.md', kind: 'note' } as Entry
  const open = vi.fn(async () => true)
  const reveal = vi.fn()
  const crumb = vi.fn()
  const tools = vi.fn()
  const { host, names, buttons } = bar(note(), {
    item: undefined,
    doc: null,
    open,
    reveal,
    chat: { subject, crumb, tools },
  })
  expect(names).toEqual(['English', 'Words', '🚇 Exit 8'])
  expect(host.querySelector('.crumbs .chat-crumb')).not.toBeNull()
  expect(host.querySelector('.chat-tools')).not.toBeNull()
  expect(crumb).toHaveBeenCalled()
  expect(tools).toHaveBeenCalled()
  await act(async () => buttons[0].click())
  expect(reveal).toHaveBeenCalledWith('English')
  await act(async () => buttons[2].click())
  expect(open).toHaveBeenCalledWith('exit')
})

it('shows ancestor folders before a fullscreen folder chat crumb', () => {
  const subject = { id: 'f-thesis', path: 'Studies/Thesis', kind: 'folder' } as Entry
  const reveal = vi.fn()
  const { host, names, buttons } = bar(note(), {
    item: undefined,
    doc: null,
    reveal,
    chat: { subject, crumb: vi.fn(), tools: vi.fn() },
  })
  expect(names).toEqual(['Studies'])
  expect(host.querySelector('.crumbs .chat-crumb')).not.toBeNull()
  act(() => buttons[0].click())
  expect(reveal).toHaveBeenCalledWith('Studies')
})
