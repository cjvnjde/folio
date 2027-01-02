// @vitest-environment jsdom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Document } from '../api'
import type { EditorHandle } from '../editor/types'
import { headings } from '../markdown/headings'
import { render } from '../ui/testing'
import { Outline } from './Outline'
import { activeOutline, buildOutline } from './outlineTree'

function doc(id: string, text: string): Document {
  return {
    id,
    path: `${id}.md`,
    kind: 'note',
    hash: '',
    size: text.length,
    text,
    revision: 1,
    threads: [],
  }
}

function editorAt(offset: number) {
  let listener: (() => void) | undefined
  let current = offset
  const ref = {
    current: {
      readingOffset: () => current,
      watchReading: (update: () => void) => {
        listener = update
        return () => {
          listener = undefined
        }
      },
    } as unknown as EditorHandle,
  }
  return {
    ref,
    move(next: number) {
      current = next
      listener?.()
    },
  }
}

function buttonNamed(host: HTMLElement, name: string) {
  return [...host.querySelectorAll('button')].find(
    (btn) => (btn.getAttribute('aria-label') ?? btn.textContent?.trim()) === name,
  )
}

describe('outlineTree', () => {
  it('normalizes H2-only notes to depth 1 and handles skipped levels without empty depths', () => {
    const h2Only = buildOutline(headings('## Alpha\n### Beta\n#### Gamma\n## Delta'))
    expect(h2Only.map((n) => [n.heading.title, n.depth, n.children.length])).toEqual([
      ['Alpha', 1, 1],
      ['Delta', 1, 0],
    ])
    expect(h2Only[0].children[0].depth).toBe(2)
    expect(h2Only[0].children[0].children[0].depth).toBe(3)

    const skipped = buildOutline(headings('# Top\n### Jumped\n## Sibling'))
    expect(skipped[0].children.map((n) => [n.heading.title, n.depth])).toEqual([
      ['Jumped', 2],
      ['Sibling', 2],
    ])
  })

  it('tracks active node, active parent branch, and collapsed ancestor fallback', () => {
    const list = headings('# One\n## Sub\n### Deep\n# Two')
    const tree = buildOutline(list)
    const deep = list[2]

    expect(activeOutline(tree, deep.from, new Set())).toEqual({ current: 'deep', branch: 'sub' })
    expect(activeOutline(tree, deep.from, new Set(['sub']))).toEqual({ current: 'sub', branch: 'one' })
    expect(activeOutline(tree, deep.from, new Set(['one']))).toEqual({ current: 'one', branch: undefined })
  })
})

describe('Outline', () => {
  it('renders nested guide groups, toggles branches like folders, and jumps on heading or row click', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 1
    })
    const scroll = vi.fn()
    Element.prototype.scrollIntoView = scroll
    const open = vi.fn()
    const text = '# Overview\n\nIntro\n\n## Storage\n\nBody\n\n### Merge\n\nDetails\n\n# Deploy'
    const mergeOffset = text.indexOf('### Merge')
    const { ref } = editorAt(mergeOffset)

    const { host, rerender } = render(
      <Outline doc={doc('n1', text)} editor={ref} open={open} close={vi.fn()} />,
      'outline-panel',
    )

    expect(buttonNamed(host, 'Merge')?.getAttribute('aria-current')).toBe('location')
    expect(host.querySelector('[data-outline-group="storage"]')?.hasAttribute('data-active-branch')).toBe(
      true,
    )

    act(() => buttonNamed(host, 'Storage')!.click())
    expect(open).toHaveBeenCalledWith('storage')

    // Clicking the indented row area outside buttons also navigates to that heading.
    open.mockClear()
    const mergeRow = buttonNamed(host, 'Merge')!.closest('.outline-row') as HTMLElement
    act(() => mergeRow.click())
    expect(open).toHaveBeenCalledWith('merge')

    // Collapse "Storage" using its folder-like chevron button without navigating.
    open.mockClear()
    const toggle = buttonNamed(host, 'Collapse Storage')!
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    act(() => toggle.click())
    expect(open).not.toHaveBeenCalled()
    expect(buttonNamed(host, 'Expand Storage')?.getAttribute('aria-expanded')).toBe('false')
    // Active indicator moves up to the collapsed ancestor.
    expect(buttonNamed(host, 'Storage')?.getAttribute('aria-current')).toBe('location')
    expect(host.querySelector('[data-outline-group="overview"]')?.hasAttribute('data-active-branch')).toBe(
      true,
    )

    // Keyboard ArrowRight expands again, ArrowLeft collapses.
    act(() => {
      buttonNamed(host, 'Storage')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      )
    })
    expect(buttonNamed(host, 'Collapse Storage')?.getAttribute('aria-expanded')).toBe('true')
    expect(buttonNamed(host, 'Merge')?.getAttribute('aria-current')).toBe('location')

    // Flat outlines omit the chevron spacer column.
    rerender(<Outline doc={doc('n2', '## First\n\n## Second')} editor={ref} open={open} close={vi.fn()} />)
    expect(host.querySelector('.outline-spacer')).toBeNull()
    expect(host.querySelector('.outline-toggle')).toBeNull()

    vi.restoreAllMocks()
  })
})
