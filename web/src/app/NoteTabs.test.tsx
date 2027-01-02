// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Entry } from '../api'
import { render } from '../ui/testing'
import '../ui/testingDom'
import { NoteTabs } from './NoteTabs'

const note = (id: string, path: string): Entry => ({
  id,
  path,
  kind: 'note',
  revision: 1,
  hash: '',
  size: 1,
})

function draw(props: Partial<ComponentProps<typeof NoteTabs>> = {}) {
  const a = note('a', 'Trips/Alpine escape.md')
  const b = note('b', 'Reading/🌅 Sunrise.md')
  const entries = props.entries ?? props.tabs ?? [a, b]
  return render(
    <NoteTabs
      tabs={[a, b]}
      active="a"
      entries={entries}
      vault={{ assetURL: async () => '', online: true }}
      small={false}
      onSelect={() => {}}
      onClose={() => {}}
      onCloseOthers={() => {}}
      onCloseRight={() => {}}
      onReveal={() => {}}
      {...props}
    />,
  )
}

describe('NoteTabs', () => {
  it('renders floating tabs with active current marker and close controls', async () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const { host } = draw({ onSelect, onClose })

    const tabs = [...host.querySelectorAll('.note-tab')]
    expect(tabs).toHaveLength(2)
    expect(tabs[0].getAttribute('aria-current')).toBe('page')
    expect(tabs[1].getAttribute('aria-current')).toBeNull()
    expect(tabs[0].querySelector('.file-title')?.textContent).toBe('Alpine escape')
    expect(tabs[1].querySelector('.note-tab-emoji')?.textContent).toBe('🌅')
    expect(tabs[1].querySelector('.note-tab-label')?.textContent).toBe('Sunrise')

    await act(async () => tabs[1].querySelector<HTMLButtonElement>('.note-tab-btn')!.click())
    expect(onSelect).toHaveBeenCalledWith('b')

    await act(async () => tabs[1].querySelector<HTMLButtonElement>('.note-tab-close')!.click())
    expect(onClose).toHaveBeenCalledWith('b')
  })

  it('hides close button when only one tab is open', () => {
    const a = note('a', 'Trips/Alpine escape.md')
    const { host } = draw({ tabs: [a], active: 'a' })
    expect(host.querySelectorAll('.note-tab')).toHaveLength(1)
    expect(host.querySelector('.note-tab-close')).toBeNull()
  })

  it('disambiguates colliding tab names with their parent folder', () => {
    const trips = note('t', 'Trips/Overview.md')
    const work = note('w', 'Work/Q3/Overview.md')
    const unique = note('u', 'Trips/Alpine.md')
    const { host } = draw({ tabs: [trips, work, unique], active: 't' })

    const hints = [...host.querySelectorAll('.note-tab')].map(
      (tab) => tab.querySelector('.note-tab-folder')?.textContent ?? null,
    )
    expect(hints).toEqual(['Trips', 'Q3', null])
  })

  it('closes a tab on middle-click when multiple tabs are open', () => {
    const onClose = vi.fn()
    const { host } = draw({ onClose })
    const second = host.querySelectorAll('.note-tab')[1]
    act(() => {
      second.dispatchEvent(new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }))
    })
    expect(onClose).toHaveBeenCalledWith('b')
  })

  it('renders a compact mobile title card and tab counter sheet trigger on small screens', async () => {
    const onSelect = vi.fn()
    const { host } = draw({ small: true, onSelect })
    expect(host.querySelector('.note-tab-mobile')?.textContent).toBe('Alpine escape')
    const count = host.querySelector<HTMLButtonElement>('.note-tabs-count')!
    expect(count.textContent).toBe('2')

    await act(async () => count.click())
    const rows = [...document.querySelectorAll('.note-tabs-sheet-row')]
    expect(rows).toHaveLength(2)
    await act(async () => rows[1].querySelector<HTMLButtonElement>('.note-tabs-sheet-pick')!.click())
    expect(onSelect).toHaveBeenCalledWith('b')
  })
})
