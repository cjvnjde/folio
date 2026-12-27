// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Entry } from '../../api'
import { redraw } from '../text/reveal'
import type { EditorProps } from '../types'
import { openNote, settled } from '../testing/testNote'
import { blockMenus } from '../render/blockMenu'
import { sizesFor } from '../render/layout'

async function openBlock(text: string) {
  const { view } = await openNote(text)
  return { view, block: view.contentDOM.querySelector<HTMLElement>('.folio-rendered')! }
}
describe('a table that got shorter without being drawn again', () => {
  const source = '| Name | N |\n| --- | --- |\n| a long name | 1 |'
  const shorter = source.replace('a long name', 'x')
  async function shorten() {
    const note = await openBlock(`before\n\n${source}\n\nafter`)
    const cell = note.block.querySelector('table')!.rows[1].cells[0]
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    const field = note.block.querySelector('textarea')!
    field.value = 'x'
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(note.view.state.doc.toString()).toBe(`before\n\n${shorter}\n\nafter`)
    expect(note.block.isConnected).toBe(true)
    return { ...note, cell }
  }

  it('offers its own text in the menu', async () => {
    const { block, cell } = await shorten()
    const menu = blockMenus.get(block)!(cell)
    expect(menu.range.quote).toBe(shorter)
    expect(menu.block.quote).toBe(shorter)
  })

  it('takes the caret from a click beside it', async () => {
    const { view, block } = await shorten()
    block.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 500 }))
    expect(view.state.selection.main.head).toBe('before\n\n'.length + shorter.length)
  })
})

describe('deleting a block from its menu', () => {
  it.each([
    ['diagram', '```mermaid\npie\n```'],
    ['equation', '$$\nx\n$$'],
    ['view', '```folio-view\nsource: notes\n```'],
    ['table', '| A |\n| --- |\n| 1 |'],
    ['HTML preview', '```html-embed\n<p>\n```'],
    ['gallery', '![a](a.png) ![b](b.png)'],
    ['image', '![[Photo.png]]'],
    ['canvas', '![[Plan.excalidraw]]'],
    ['audio', '![[Memo.m4a]]'],
    ['embed', '![[Packing list]]'],
  ])('takes the lines of the %s', async (subject, source) => {
    const { view, block } = await openBlock(`One\n\n${source}\n\nTwo`)
    const menu = blockMenus.get(block)!(block)
    expect(menu.subject).toBe(subject)
    menu.remove()
    expect(view.state.doc.toString()).toBe('One\n\nTwo')
    undo(view)
    expect(view.state.doc.toString()).toBe(`One\n\n${source}\n\nTwo`)
    // The page then shows the block, and not where the caret was before.
    expect(view.state.selection.main.from).toBe('One\n\n'.length)
  })

  it('takes the name of a table along, and leaves the text around an equation', async () => {
    const table = await openBlock('One\n\n<!-- folio:table costs -->\n| A |\n| --- |\n| 1 |\n\nTwo')
    blockMenus.get(table.block)!(table.block).remove()
    expect(table.view.state.doc.toString()).toBe('One\n\nTwo')
    const { view } = await openNote('So $x$ is it')
    const equation = view.contentDOM.querySelector<HTMLElement>('.folio-inline-rendered')!
    blockMenus.get(equation)!(equation).remove()
    expect(view.state.doc.toString()).toBe('So is it')
  })
})

describe('the sizes in the menu of a block', () => {
  const picture = '![[Photo.png]]',
    row = '![a](a.png) ![b](b.png)',
    table = '| A |\n| --- |\n| 1 |',
    board = '```folio-view\nlayout: board\n```'

  it.each([
    [table, 'table', true],
    [picture, 'embed', true],
    [row, 'gallery', false],
    [board, 'view', false],
  ])('go back once %j has another one', async (source, kind, widens) => {
    const entries = ['a.png', 'b.png'].map((path) => ({ kind: 'asset', id: path, path }) as Entry)
    const { view } = await openNote(source, { entries, assetURL: async () => 'data:,' })
    const block = view.contentDOM.querySelector<HTMLElement>('.folio-rendered')!
    // The handles of a row come with its first picture.
    block.querySelector('.fr-picture > img')?.dispatchEvent(new Event('load'))
    const menu = () => blockMenus.get(block)!(block)
    expect(menu()).toMatchObject({ widens, resized: false })
    const sizes = sizesFor.get(view)!
    sizes.set(0, source.length, kind, { width: 0, height: 200 })
    expect(menu()).toMatchObject({ widens, resized: true })
    if (!widens) return
    sizes.set(0, source.length, kind, { width: 900, height: 0, fullWidth: true })
    expect(menu()).toMatchObject({ widens: false, resized: true })
  })

  it('leaves them out where the styles hide the handles', async () => {
    const { block } = await openBlock('![[Memo.m4a]]')
    block.querySelector<HTMLElement>('.fr-handles')!.style.display = 'none'
    expect(blockMenus.get(block)!(block)).toMatchObject({ widens: false, resized: false })
  })
})

describe('a picture in its place', () => {
  const one = '![a](a.png)'
  const row = '![a](a.png) ![b](b.png)'
  const drawn = async (text: string) => {
    const { view } = await openNote(text)
    return view.contentDOM.querySelector<HTMLElement>('.folio-rendered, .folio-inline-rendered')
  }

  it('is moved in as far as the spaces in front of it', async () => {
    for (const pictures of [one, row]) {
      expect((await drawn(`Up\n${pictures}`))!.style.getPropertyValue('--li-pad')).toBe('')
      expect((await drawn(`Up\n  ${pictures}`))!.style.getPropertyValue('--li-pad')).toBe('1.5em')
      expect((await drawn(`Up\n\n   ${pictures}`))!.style.getPropertyValue('--li-pad')).toBe('2.25em')
      // At least as far as the text of its item.
      expect((await drawn(`- a\n  ${pictures}`))!.style.getPropertyValue('--li-pad')).toBe('1.5em')
      expect((await drawn(`- a\n    ${pictures}`))!.style.getPropertyValue('--li-pad')).toBe('3em')
      expect(await drawn(`Up\n\n    ${pictures}`)).toBeNull()
    }
  })

  it('has room for the spaces in front of it in a quote', async () => {
    const host = (await drawn(`> Up\n>   ${one}`))!
    const space = host.closest('.cm-line')!.querySelector<HTMLElement>('.folio-indent')!
    expect([space.textContent, space.style.width]).toEqual(['  ', '1.5em'])
  })

  it('goes on in the line with the text around it, and a row takes all of the width', async () => {
    for (const text of [`Look ${one} here`, `- [ ] ${one}`, `> ${one}`, `> [!note]\n> ${one}`])
      expect((await drawn(text))!.className).toBe('folio-inline-rendered folio-picture-in-text')
    for (const text of [`- ${row}`, `> ${row}`])
      expect((await drawn(text))!.className).toBe('folio-inline-rendered folio-row-in-text')
  })
})

it('keeps the place of a row of pictures for those that stay', async () => {
  const row = '![a](a.png) ![b](b.png) ![c](c.png)'
  const { view, block } = await openBlock(`One\n\n${row}\n\nTwo`)
  sizesFor.get(view)!.measure(row, 250)
  const last = [...block.querySelectorAll('[data-image-offset]')].at(-1)!
  blockMenus.get(block)!(last).remove()
  expect(view.state.doc.toString()).toBe('One\n\n![a](a.png) ![b](b.png)\n\nTwo')
  const rest = view.contentDOM.querySelector<HTMLElement>('.folio-rendered')!
  expect(rest.style.getPropertyValue('--preview-height')).toBe('250px')
})

it('remembers the height of an embedded note, not of a diagram in it', async () => {
  const observers = new Map<Element, (entries: object[]) => void>()
  const before = ResizeObserver
  onTestFinished(() => void vi.stubGlobal('ResizeObserver', before))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private changed: (entries: object[]) => void) {}
      observe(element: Element) {
        observers.set(element, this.changed)
      }
      disconnect() {}
    },
  )
  const { view, block } = await openBlock('![[Trail notes]]')
  const diagram = document.createElement('span')
  diagram.className = 'fr-diagram'
  Object.defineProperty(diagram, 'offsetHeight', { value: 114 })
  block.querySelector('.fr-body')!.append(diagram)
  observers.get(block)!([{ contentRect: { height: 466 } }])
  expect(sizesFor.get(view)!.measure('![[Trail notes]]')).toBe(466)
})

describe('a block that shows files of the vault', () => {
  const file = (path: string, hash = path): Entry => ({
    kind: path.endsWith('.md') ? 'note' : 'asset',
    id: path,
    path,
    hash,
    revision: 1,
    size: 10,
  })
  const texts: Record<string, string> = {
    'One.md': 'one ![[Two]]',
    'Two.md': 'two ![[Three]]',
    'Three.md': 'three #tag',
  }
  const notes = Object.keys(texts).map((path) => file(path))
  const read = async (id: string) => ({ ...file(id), text: texts[id], threads: [] })

  async function openWith(text: string, entries: Entry[]) {
    const note = await openNote(text, {
      entries,
      read,
      assetURL: async () => 'data:,',
    })
    const block = () => note.view.contentDOM.querySelector<HTMLElement>('.folio-rendered')!
    const before = block()
    return {
      block,
      /** Whether the block keeps its element with these changes. */
      keeps: async (props: Partial<EditorProps>) => {
        note.update(props)
        note.view.dispatch({ effects: redraw.of(null) })
        await settled()
        return block() === before
      },
    }
  }

  it('keeps an embedded note while other files change', async () => {
    const { block, keeps } = await openWith('![[One]]', [...notes, file('Other.md')])
    await vi.waitUntil(() => block().textContent.includes('three'))
    expect(await keeps({ entries: [...notes, file('Other.md', 'changed'), file('New.md')] })).toBe(true)
    expect(block().textContent).toContain('three')
  })

  it.each(Object.keys(texts))('draws an embedded note again when %s changes', async (path) => {
    const { block, keeps } = await openWith('![[One]]', notes)
    await vi.waitUntil(() => block().textContent.includes('three'))
    expect(
      await keeps({ entries: notes.map((one) => (one.id === path ? file(path, 'changed') : one)) }),
    ).toBe(false)
  })

  it('draws an embedded note again when the colors of the page change', async () => {
    const { block, keeps } = await openWith('![[One]]', notes)
    await vi.waitUntil(() => block().textContent.includes('three'))
    expect(await keeps({ dark: true })).toBe(false)
  })

  it.each([
    '![[cat.png]]',
    '![[cat.png]]\n![](dog.png)',
    '<p><img src="cat.png"></p>',
    '|A|\n|-|\n|![[cat.png]]|',
  ])('keeps the pictures of %j until one of them changes', async (text) => {
    const pictures = [file('cat.png'), file('dog.png')]
    const { keeps } = await openWith(text, pictures)
    expect(await keeps({ entries: [...pictures, file('New.md')], dark: true })).toBe(true)
    expect(await keeps({ entries: [file('cat.png', 'changed'), pictures[1]] })).toBe(false)
  })

  it('opens a tag in a kept note the way the app does now', async () => {
    const { block, keeps } = await openWith('![[One]]', notes)
    await vi.waitUntil(() => block().textContent.includes('three'))
    const onTag = vi.fn()
    expect(await keeps({ entries: [...notes, file('New.md')], onTag })).toBe(true)
    block().querySelector<HTMLElement>('.folio-tag')!.click()
    expect(onTag.mock.calls).toEqual([['tag']])
  })

  it('shows a picture once it is in the vault', async () => {
    const { block, keeps } = await openWith('![[cat.png]]', [file('Other.md')])
    expect(block().textContent).toContain('Not found')
    expect(await keeps({ entries: [file('Other.md'), file('cat.png')] })).toBe(false)
    expect(block().querySelector('.fr-picture')).not.toBeNull()
  })
})

it('keeps the focus on the box of a to-do that is checked', async () => {
  const { view } = await openNote('- [ ] one\n- [ ] two')
  const box = view.contentDOM.querySelectorAll<HTMLInputElement>('.folio-task')[1]
  box.focus()
  box.click()
  expect(view.state.doc.toString()).toBe('- [ ] one\n- [x] two')
  expect(document.activeElement).toBe(box)
  expect(box.getAttribute('aria-label')).toBe('Mark incomplete')
  undo(view)
  expect(box.checked).toBe(false)
})
