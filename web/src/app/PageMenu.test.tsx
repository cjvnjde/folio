// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Document } from '../api'
import type { Vault } from '../sync/types'
import { render } from '../ui/testing'
import { PageMenu } from './PageMenu'
import type { Panels } from './usePanels'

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

// Opens the menu and gives the item for the archive.
async function zipItem(state: Partial<Vault>) {
  const { host } = render(
    <PageMenu
      doc={doc}
      vault={{ entries: [doc], online: true, expired: false, ...state } as Vault}
      editor={{ current: null }}
      panels={{} as Panels}
      tools={[]}
      touch={false}
      showHistory={() => {}}
      open={async () => true}
    />,
  )
  await act(async () => host.querySelector('button')!.click())
  return [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(
    (item) => item.textContent?.trim() === 'Download ZIP',
  )!
}

it('sends the latest changes before it downloads the archive', async () => {
  const downloads: string[] = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(`${this.download} from ${this.getAttribute('href')}`)
  })
  onTestFinished(() => click.mockRestore())
  let sent = () => {}
  const item = await zipItem({ sync: () => new Promise<void>((resolve) => (sent = resolve)) })
  await act(async () => item.click())
  expect(downloads).toEqual([])
  await act(async () => sent())
  expect(downloads).toEqual(['Plan 1.2.zip from /api/files/plan/zip'])
})

it.each([
  { online: true, expired: false, disabled: false },
  { online: false, expired: false, disabled: true },
  { online: true, expired: true, disabled: true },
])('offers the archive only while the server can make it: %o', async ({ disabled, ...state }) => {
  expect((await zipItem(state)).hasAttribute('data-disabled')).toBe(disabled)
})
