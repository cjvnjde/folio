// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Document } from '../api'
import type { EditorRef } from '../editor/types'
import type { Patch } from '../markdown/passages'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { notify } from '../ui/Toasts'
import { exportPdf } from './exportPdf'
import { PageMenu } from './PageMenu'
import type { Panels } from './usePanels'

vi.mock('./exportPdf', () => ({ exportPdf: vi.fn() }))
vi.mock('../ui/Toasts', () => ({ notify: vi.fn() }))

const doc: Document = {
  id: 'plan',
  path: 'Work/Plan 1.2.md',
  kind: 'note',
  revision: 1,
  hash: '',
  size: 1,
  text: '',
  threads: [],
}

// Opens the menu and gives its items.
async function open(state: Partial<Vault> = {}, props: Partial<ComponentProps<typeof PageMenu>> = {}) {
  const { host } = render(
    <PageMenu
      file={doc}
      doc={doc}
      vault={{ entries: [doc], online: true, expired: false, ...state } as Vault}
      editor={{ current: null }}
      panels={{} as Panels}
      source={false}
      toggleSource={() => {}}
      spelling
      comments={false}
      touch={false}
      showHistory={() => {}}
      open={async () => true}
      {...props}
    />,
  )
  await act(async () => host.querySelector('button')!.click())
  const items = [...document.querySelectorAll<HTMLElement>('[role^=menuitem]')]
  return (name: string) => items.find((item) => item.textContent?.trim().startsWith(name))
}

it.each([
  ['Contents', 'true', ['showOutline', false]],
  ['Backlinks', 'true', ['showSide', null]],
  ['Version history', 'false', ['showSide', 'History']],
  ['Source', 'false', ['toggleSource', true]],
])('shows and hides what goes with the note: %s', async (name, checked, call) => {
  const calls: unknown[][] = []
  const panels = {
    outline: true,
    side: 'Backlinks',
    showOutline: (on: boolean) => calls.push(['showOutline', on]),
    showSide: (kind: string | null) => calls.push(['showSide', kind]),
  } as unknown as Panels
  const item = (await open({}, { panels, toggleSource: () => calls.push(['toggleSource', true]) }))(name)!
  expect(item.getAttribute('aria-checked')).toBe(checked)
  await act(async () => item.click())
  expect(calls).toEqual([call])
})

it.each([
  ['Text', 'true', '---\nspelling: false\n---\nText'],
  ['---\nspelling: false\n---\nText', 'false', 'Text'],
])('turns the check of the spelling on and off in the note: %j', async (text, checked, result) => {
  const revise = vi.fn((_base: string, _patches: Patch[]) => true)
  const editor = { current: { getText: () => text, revise } } as unknown as EditorRef
  const item = (await open({}, { editor }))('Check spelling')!
  expect(item.getAttribute('aria-checked')).toBe(checked)
  await act(async () => item.click())
  const [base, [{ from, to, replacement }]] = revise.mock.calls[0]
  expect(base).toBe(text)
  expect(text.slice(0, from) + replacement + text.slice(to)).toBe(result)
})

it('has no switch for the spelling when no note is checked', async () => {
  expect((await open({}, { spelling: false }))('Check spelling')).toBeUndefined()
})

it.each([true, false])('has the comments only when the top bar does not: %o', async (comments) => {
  const item = await open({}, { comments })
  expect(!!item('Comments')).toBe(comments)
})

it('sends the latest changes before it downloads the archive', async () => {
  const downloads: string[] = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(`${this.download} from ${this.getAttribute('href')}`)
  })
  onTestFinished(() => click.mockRestore())
  let sent = () => {}
  const item = await open({ sync: () => new Promise<void>((resolve) => (sent = resolve)) })
  await act(async () => item('Download ZIP')!.click())
  expect(downloads).toEqual([])
  await act(async () => sent())
  expect(downloads).toEqual(['Plan 1.2.zip from /api/files/plan/zip'])
})

it.each([
  { online: true, expired: false, disabled: false },
  { online: false, expired: false, disabled: true },
  { online: true, expired: true, disabled: true },
])('offers the archive only while the server can make it: %o', async ({ disabled, ...state }) => {
  const item = await open(state)
  expect(item('Download ZIP')!.hasAttribute('data-disabled')).toBe(disabled)
})

it.each([
  ['Plan.excalidraw', true],
  ['prices.csv', true],
  ['Paper.pdf', true],
  // Its page has a button for it.
  ['harbor.png', false],
])('downloads a file that has no button for it on its page: %s', async (path, has) => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  onTestFinished(() => click.mockRestore())
  const file = { ...doc, id: 'file', path, kind: 'asset' } as const
  const flush = vi.fn(async () => {})
  const assetURL = vi.fn(async (id: string) => `blob:${id}`)
  const item = await open({ flush, assetURL }, { file, doc: null })
  expect(item('Version history')).toBeDefined()
  expect(!!item('Download')).toBe(has)
  if (!has) return
  await act(async () => item('Download')!.click())
  expect(assetURL).toHaveBeenCalledExactlyOnceWith('file')
  // It is the file with what was changed a moment ago.
  expect(flush.mock.invocationCallOrder[0]).toBeLessThan(assetURL.mock.invocationCallOrder[0])
  expect(click).toHaveBeenCalledOnce()
})

it('exports what is typed but not saved yet, also without a connection', async () => {
  const editor = { current: { getText: () => 'Typed just now' } } as ComponentProps<typeof PageMenu>['editor']
  const vault = { entries: [doc], online: false } as unknown as Vault
  const item = await open({}, { editor, vault, touch: true })
  await act(async () => item('Export as PDF')!.click())
  expect(exportPdf).toHaveBeenCalledWith({ ...doc, text: 'Typed just now' }, vault, true)
})

it('moves the open note to trash and can restore it from the toast', async () => {
  vi.mocked(notify).mockClear()
  const trash = vi.fn(async () => {})
  const restore = vi.fn(async () => {})
  const styled = { ...doc, id: 'nia', path: 'English/Words/Anime/⚔️ Nia Liston.md' }
  const item = await open({ trash, restore }, { file: styled, doc: styled })
  const menuItem = item('Move to trash')!
  expect(menuItem.classList.contains('danger')).toBe(true)
  await act(async () => menuItem.click())
  expect(trash).toHaveBeenCalledExactlyOnceWith('nia')
  const [message, undo] = vi.mocked(notify).mock.lastCall!
  expect(message).toBe('Moved “Nia Liston” to trash')
  await act(async () => undo!())
  expect(restore).toHaveBeenCalledExactlyOnceWith('nia')
})

it('moves an open attachment to trash and reports failures', async () => {
  vi.mocked(notify).mockClear()
  const file = { ...doc, id: 'map', path: 'assets/map.png', kind: 'asset' } as const
  const trash = vi.fn(async () => {})
  const restore = vi.fn(async () => {
    throw new Error('Disk full')
  })
  const item = await open({ trash, restore }, { file, doc: null })
  await act(async () => item('Move to trash')!.click())
  expect(trash).toHaveBeenCalledExactlyOnceWith('map')
  const [message, undo] = vi.mocked(notify).mock.lastCall!
  expect(message).toBe('Moved “map.png” to trash')
  await act(async () => undo!())
  expect(vi.mocked(notify).mock.lastCall).toEqual(['Disk full'])

  const failing = vi.fn(async () => {
    throw new Error('Cannot delete')
  })
  const second = await open({ trash: failing }, { file, doc: null })
  await act(async () => second('Move to trash')!.click())
  expect(vi.mocked(notify).mock.lastCall).toEqual(['Cannot delete'])
})
