// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import { webAddress } from './linkEditor'
import { openEditor } from './testMount'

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

describe('a link from the selected text', () => {
  // Two "‸" in the text mark what is selected.
  async function link(marked: string, address: string) {
    const [before, selected] = marked.split('‸')
    const editor = await openEditor(marked.replaceAll('‸', ''))
    await editor.do((view) =>
      view.dispatch({ selection: { anchor: before.length, head: before.length + selected.length } }),
    )
    await editor.do(() => editor.handle.format('link'))
    const form = editor.host.querySelector<HTMLFormElement>('.folio-link-tools')!
    form.querySelector('input')!.value = address
    await editor.do(() => form.requestSubmit())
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
  ])('ends with its block and crosses no marks in %j', async (before, after) => {
    const editor = await link(before, 'a.org')
    expect(editor.saved()).toBe(after)
    await editor.do(undo)
    expect(editor.view.state.sliceDoc()).toBe(before.replaceAll('‸', ''))
    await editor.close()
  })
})
