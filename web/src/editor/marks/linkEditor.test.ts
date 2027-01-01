// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Entry } from '../../api'
import { type } from '../../ui/testing'
import { webAddress } from './linkEditor'
import { formatting } from '../text/presentation'
import { openEditor } from '../testing/testMount'

const files = new Set(['notes.app', 'report.pdf'])
const address = (target: string) => webAddress(target, (path) => files.has(path))

it('completes a bare web address', () => {
  expect(address('example.com')).toBe('https://example.com')
  expect(address('www.example.org/a/b?c=1#d')).toBe('https://www.example.org/a/b?c=1#d')
  expect(address('example.com:8080/x')).toBe('https://example.com:8080/x')
})

it('keeps paths, files, anchors and complete addresses', () => {
  for (const target of [
    'note.md',
    'folder/note.md',
    'folder/example.com',
    'notes.app',
    'report.pdf',
    'Some note',
    '#heading',
    'https://example.com',
    'mailto:me@example.com',
    '../example.com',
  ])
    expect(address(target)).toBe(target)
})

const entries = ['Trips/Packing list.md', 'Trips/Alps.md', 'Trips/map (old).png', 'Ideas.md', 'note.md'].map(
  (path): Entry => ({
    id: path === 'note.md' ? 'note' : path,
    path,
    kind: path.endsWith('.md') ? 'note' : 'asset',
    hash: '',
    size: 0,
    revision: 1,
  }),
)

// Opens the field for a link. Two "‸" in the text mark what is selected.
async function openField(marked: string) {
  const [before, selected] = marked.split('‸')
  const editor = await openEditor(marked.replaceAll('‸', ''), { entries })
  await editor.do((view) =>
    view.dispatch({ selection: { anchor: before.length, head: before.length + selected.length } }),
  )
  await editor.do(() => editor.handle.format('link'))
  const field = editor.host.querySelector<HTMLInputElement>('.folio-link-tools input')!
  const press = (key: string) =>
    act(async () => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })
  const options = () =>
    [...editor.host.querySelectorAll('.folio-link-tools [role=option]')].map((option) => option.textContent)
  return { ...editor, field, press, options }
}

describe('a link from the selected text', () => {
  async function link(marked: string, address: string) {
    const editor = await openField(marked)
    type(editor.field, address)
    await editor.do(() => editor.field.form!.requestSubmit())
    return editor
  }

  it.each([
    ['- ‸one\n‸- two', '- [one](https://a.org)\n- two'],
    ['- ‸one\n- two‸', '- [one](https://a.org)\n- [two](https://a.org)'],
    ['‸see [this](x.md) and [[that]] ‸too', '[see this and that](https://a.org) too'],
    ['a [b ‸c](x.md) d‸', 'a [b c d](https://a.org)'],
    ['a [‸b‸](x.md)', 'a [b](https://a.org)'],
    ['- **‸one**\n- *two‸*', '- [**one**](https://a.org)\n- [*two*](https://a.org)'],
    ['**a ‸b** c‸ d', '[**a b** c](https://a.org) d'],
    ['a **b [c‸](x.md) d** e‸', 'a [**b c d** e](https://a.org)'],
    ['one‸‸', 'one[https://a.org](https://a.org)'],
    ['at https://b‸‸.org now', 'at https://a.org now'],
    ['a [‸b‸](x.md "Two words")', 'a [b](https://a.org "Two words")'],
    [String.raw`a [‸b‸](x.md "a \"b\" c")`, String.raw`a [b](https://a.org "a \"b\" c")`],
    ['a [‸b‸](x.md (Two words))', 'a [b](https://a.org (Two words))'],
    ['at <https://b‸.‸org> now', 'at <https://a.org> now'],
  ])('ends with its block and crosses no marks in %j', async (before, after) => {
    const editor = await link(before, 'a.org')
    expect(editor.saved()).toBe(after)
    await editor.do(undo)
    expect(editor.view.state.sliceDoc()).toBe(before.replaceAll('‸', ''))
    await editor.close()
  })
})

it.each([
  ['a [‸b c‸](x.md "T") d', 'a [b c](https://a.org "T") d'],
  ['a [**‸b‸**](x.md) d', 'a [**b**](https://a.org) d'],
  ['a [[Alps|‸hut‸]] d', 'a [hut](https://a.org) d'],
  ['a [[‸Alps‸]] d', 'a [Alps](https://a.org) d'],
  ['a ‸b‸ d', 'a [b](https://a.org) d'],
  ['a [‸b‸ c](x.md) d', 'a [https://a.org c](x.md) d'],
])('changes where %j leads when an address is pasted over it', async (marked, after) => {
  const [before, selected] = marked.split('‸')
  const editor = await openEditor(marked.replaceAll('‸', ''), { entries })
  await editor.do((view) => {
    view.dispatch({ selection: { anchor: before.length, head: before.length + selected.length } })
    const event = new Event('paste', { bubbles: true, cancelable: true })
    const getData = (type: string) => (type === 'text/plain' ? 'https://a.org' : '')
    view.contentDOM.dispatchEvent(Object.assign(event, { clipboardData: { getData, files: [] } }))
  })
  expect(editor.saved()).toBe(after)
  await editor.close()
})

describe('the field for a link', () => {
  it.each([
    ['the ‸list‸ here', 'pack', 'the [list](Trips/Packing%20list.md) here'],
    ['‸‸', 'pack', '[Packing list](Trips/Packing%20list.md)'],
    ['a [‸[Alps|hut]‸]', 'pack', 'a [[Packing list|hut]]'],
    ['a [[‸Alps‸]]', 'pack', 'a [[Packing list]]'],
    ['a ‸map‸', 'old', 'a [map](Trips/map%20%28old%29.png)'],
    ['a https://b‸‸.org', 'pack', 'a [Packing list](Trips/Packing%20list.md)'],
  ])('finds a file for %j', async (before, typed, after) => {
    const editor = await openField(before)
    expect(editor.options()).toEqual([])
    type(editor.field, typed)
    expect(editor.options()).toHaveLength(1)
    await editor.press('Enter')
    expect(editor.saved()).toBe(after)
    expect(editor.view.hasFocus).toBe(true)
    await editor.close()
  })

  it('takes an address and a new name as they are typed', async () => {
    const editor = await openField('‸here‸')
    for (const typed of ['https://alps.org', 'alps.org', 'mailto:me@alps.org', 'Alps 2028']) {
      type(editor.field, typed)
      expect(editor.options()).toEqual([])
    }
    await editor.close()
  })

  it('closes the list first, then the field', async () => {
    const editor = await openField('‸here‸')
    type(editor.field, 'pack')
    await editor.press('Escape')
    expect(editor.field.isConnected).toBe(true)
    expect(editor.field.value).toBe('pack')
    await editor.press('Escape')
    expect(editor.field.isConnected).toBe(false)
    expect(editor.saved()).toBe('here')
    await editor.close()
  })
})

describe('the field for a link while the note changes on another device', () => {
  it('stays with what was typed, and makes the link where the words are by then', async () => {
    const editor = await openField('one ‸two‸ three')
    type(editor.field, 'a.org')
    await editor.receive('Zero, one two three\n\nfar away')
    expect(editor.field.isConnected).toBe(true)
    expect(editor.host.querySelector('.folio-link-target')!.textContent).toBe('two')
    await editor.do(() => editor.field.form!.requestSubmit())
    expect(editor.saved()).toBe('Zero, one [two](https://a.org) three\n\nfar away')
    await editor.close()
  })

  it('stays for an address without words', async () => {
    const editor = await openField('one‸‸')
    type(editor.field, 'a.org')
    await editor.receive('Zero, one')
    await editor.do(() => editor.field.form!.requestSubmit())
    expect(editor.saved()).toBe('Zero, one[https://a.org](https://a.org)')
    await editor.close()
  })

  it('closes when its words changed', async () => {
    const editor = await openField('one ‸two‸ three')
    await editor.receive('one 2 three')
    expect(editor.field.isConnected).toBe(false)
    await editor.close()
  })
})

describe('the actions of a link', () => {
  afterEach(() => vi.restoreAllMocks())
  const shown = (host: HTMLElement) => !!host.querySelector('.folio-link-tools')
  const focus = async (editor: Awaited<ReturnType<typeof openEditor>>) => {
    await editor.do((view) => view.focus())
    await vi.waitFor(() => expect(editor.view.state.facet(formatting)?.focused).toBe(true))
  }

  it('stay closed at the outer edges of a link and open inside it', async () => {
    const link = '[Wildwood](https://example.com)'
    const editor = await openEditor(`---\ntags: [film]\n---\n\n${link}\n\nNext`, { entries })
    const start = editor.view.state.doc.toString().indexOf(link)
    await focus(editor)
    expect(shown(editor.host)).toBe(false)
    await editor.do((view) => view.dispatch({ selection: { anchor: start } }))
    expect(shown(editor.host)).toBe(false)
    await editor.do((view) => view.dispatch({ selection: { anchor: start + link.length } }))
    expect(shown(editor.host)).toBe(false)
    await editor.do((view) => view.dispatch({ selection: { anchor: start + 2 } }))
    expect(shown(editor.host)).toBe(true)
    await editor.do((view) => view.dispatch({ selection: { anchor: start } }))
    expect(shown(editor.host)).toBe(false)
    await editor.close()
  })

  it('stay quiet when a note reopens, regains focus or jumps into a link, until clicked', async () => {
    // jsdom reports document.hasFocus() as false unless stubbed, which makes blur look like a window switch.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const text = 'See [Alps](Trips/Alps.md) here'
    const inside = text.indexOf('Alps') + 1
    const first = await openEditor(text, { entries })
    await focus(first)
    await first.do((view) => view.dispatch({ selection: { anchor: inside } }))
    expect(shown(first.host)).toBe(true)

    // Blurring to another control and refocusing programmatically keeps the actions quiet.
    const other = document.createElement('button')
    document.body.append(other)
    await first.do(() => other.focus())
    await vi.waitFor(() => expect(shown(first.host)).toBe(false))
    await focus(first)
    expect(shown(first.host)).toBe(false)
    other.remove()

    // Clicking on the link brings the actions back even at the same caret position.
    vi.spyOn(first.view, 'posAndSideAtCoords').mockReturnValue({ pos: inside, assoc: 1 })
    await first.do((view) =>
      view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 0, detail: 1, bubbles: true })),
    )
    expect(shown(first.host)).toBe(true)

    // Reopening from the recent cache with the caret inside the link stays quiet on focus.
    const { recent } = first
    await first.close()
    const reopened = await openEditor(text, { entries }, recent)
    await focus(reopened)
    expect(reopened.view.state.selection.main.head).toBe(inside)
    expect(shown(reopened.host)).toBe(false)

    // Jumping into a link stays quiet until the user interacts.
    await reopened.do(() => reopened.handle.jump(inside))
    expect(shown(reopened.host)).toBe(false)
    vi.spyOn(reopened.view, 'posAndSideAtCoords').mockReturnValue({ pos: inside, assoc: 1 })
    await reopened.do((view) =>
      view.contentDOM.dispatchEvent(new MouseEvent('mousedown', { button: 0, detail: 1, bubbles: true })),
    )
    expect(shown(reopened.host)).toBe(true)
    await reopened.close()
  })
})
