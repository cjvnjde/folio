// @vitest-environment jsdom
import { act } from 'react'
import { beforeEach, expect, it } from 'vitest'
import type { Entry } from '../api'
import { renderHook } from '../ui/testing'
import { useBrowserTab } from './useBrowserTab'

const picture = (id: string): Entry => ({
  id,
  path: `assets/page-icons/${id}.png`,
  kind: 'asset',
  revision: 1,
  size: 1,
  hash: id,
})
const icons = () =>
  [...document.querySelectorAll('link[rel="icon"]')].map((link) => link.getAttribute('href'))
const settled = () => act(async () => {})

beforeEach(() => {
  document.head.innerHTML = '<link rel="icon" href="/folio.svg" type="image/svg+xml" />'
})

it('shows the name and the picture of a note', async () => {
  const assetURL = async (id: string) => {
    if (id === 'missing') throw new Error('Attachment not downloaded on this device.')
    return `blob:${id}`
  }
  const { rerender, unmount } = renderHook<{ name: string; icon?: string }, void>(
    ({ name, icon }) => useBrowserTab(name, icon ? picture(icon) : undefined, assetURL),
    { name: '🏖️ Porto' },
  )
  expect(document.title).toBe('🏖️ Porto')
  expect(icons()).toEqual(['/folio.svg'])
  rerender({ name: 'Rome', icon: 'rome' })
  await settled()
  expect(document.title).toBe('Rome')
  expect(icons()).toEqual(['blob:rome'])
  rerender({ name: 'Oslo', icon: 'oslo' })
  await settled()
  expect(icons()).toEqual(['blob:oslo'])
  // One that is late belongs to a note that is closed.
  rerender({ name: 'Rome', icon: 'rome' })
  rerender({ name: 'Plan' })
  await settled()
  expect(icons()).toEqual(['/folio.svg'])
  rerender({ name: 'Bern', icon: 'missing' })
  await settled()
  expect(icons()).toEqual(['/folio.svg'])
  rerender({ name: 'Rome', icon: 'rome' })
  await settled()
  unmount()
  expect(icons()).toEqual(['/folio.svg'])
})
