// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { expect, describe, it } from 'vitest'
import type { Entry } from '../../api'
import { showLink } from '../render/blockMenu'
import { openEditor } from '../testing/testMount'

const entry = (path: string, size = 10): Entry => ({
  id: path === 'note.md' ? 'note' : path,
  path,
  kind: path.endsWith('.md') ? 'note' : 'asset',
  hash: '',
  size,
  revision: 1,
})
const entries = [
  'note.md',
  'Other.md',
  'Files/people.csv',
  'Files/a [b].csv',
  'manual.pdf',
  'maps.zip',
  'green field.png',
].map((path) => entry(path))
entries.push(entry('huge.csv', 5 * 1024 ** 2))

const open = (text: string) => openEditor(text, { entries })

describe('a link in place of a preview', () => {
  async function linked(text: string, embed = text) {
    const editor = await open(text)
    const from = text.indexOf(embed)
    await editor.do((view) => showLink(view, { from, to: from + embed.length }))
    const result = editor.saved()
    const caret = editor.view.state.selection.main.head
    await editor.do(undo)
    expect(editor.saved()).toBe(text)
    await editor.close()
    return result.slice(0, caret) + '|' + result.slice(caret)
  }
  it('gets the whole name of the file, which showed nowhere before', async () => {
    expect(await linked('![people](Files/people.csv)')).toBe('[people.csv](Files/people.csv)|')
    expect(await linked('![](maps.zip)')).toBe('[maps.zip](maps.zip)|')
    expect(await linked('![a \\[b\\]](<Files/a [b].csv>)')).toBe('[a \\[b\\]](<Files/a [b].csv>)|')
    expect(await linked('![](<Files/a [b].csv>)')).toBe('[a \\[b\\].csv](<Files/a [b].csv>)|')
    expect(await linked('![green field](green%20field.png)')).toBe('[green field.png](green%20field.png)|')
  })
  it('keeps words of its own', async () => {
    expect(await linked('![The guests](Files/people.csv)')).toBe('[The guests](Files/people.csv)|')
    expect(await linked('![[Other|The plan]]')).toBe('[[Other|The plan]]|')
  })
  it('leaves out the width of a picture', async () => {
    expect(await linked('![[green field.png|480]]')).toBe('[[green field.png]]|')
  })
  it('stays where the file was', async () => {
    expect(await linked('One\n\n- Two\n- ![[Other]]\n\nThree', '![[Other]]')).toBe(
      'One\n\n- Two\n- [[Other]]|\n\nThree',
    )
  })
  it('goes back to the file with undo', async () => {
    const editor = await open('One\n\n![](maps.zip)')
    await editor.do((view) => showLink(view, { from: 5, to: 18 }))
    await editor.do(undo)
    expect(editor.view.state.selection.main.head).toBe(5)
    await editor.close()
  })
})

describe('a preview in place of a link', () => {
  // The caret is in the link.
  async function tools(text: string, link: string) {
    const editor = await open(text)
    await editor.do((view) => {
      view.focus()
      view.dispatch({ selection: { anchor: text.indexOf(link) + link.length } })
    })
    const buttons = [...editor.host.querySelectorAll<HTMLElement>('.folio-link-tools button')]
    return { ...editor, button: buttons.find((button) => button.textContent === 'Show preview') }
  }
  async function shown(text: string, link = text) {
    const { button, ...editor } = await tools(text, link)
    await editor.do(() => button!.click())
    const result = editor.saved()
    await editor.do(undo)
    expect(editor.saved()).toBe(text)
    await editor.close()
    return result
  }
  it('takes the place of a link on a line of its own', async () => {
    expect(await shown('[people.csv](Files/people.csv)')).toBe('![people.csv](Files/people.csv)')
    expect(await shown('One\n\n[[Other]]\n\nTwo', '[[Other]]')).toBe('One\n\n![[Other]]\n\nTwo')
    expect(await shown('- One\n- [[Other]]', '[[Other]]')).toBe('- One\n- ![[Other]]')
    expect(await shown('> [[Other]]', '[[Other]]')).toBe('> ![[Other]]')
  })
  it('stands below a text that has the link in it', async () => {
    const link = '[the guests](Files/people.csv)'
    const embed = '!' + link
    expect(await shown(`See ${link} for\nmore.\n\nEnd`, link)).toBe(
      `See ${link} for\nmore.\n\n${embed}\n\nEnd`,
    )
    expect(await shown(`# See ${link}\nText`, link)).toBe(`# See ${link}\n\n${embed}\n\nText`)
    expect(await shown(`# ${link}`, link)).toBe(`# ${link}\n\n${embed}`)
    expect(await shown(`- See ${link}\n- Next`, link)).toBe(`- See ${link}\n  ${embed}\n- Next`)
    expect(await shown(`> See ${link}\n> now\n\nEnd`, link)).toBe(`> See ${link}\n> now\n\n${embed}\n\nEnd`)
  })
  it('is there for a picture on the web', async () => {
    expect(await shown('[A cat](https://example.com/cat.png)')).toBe('![A cat](https://example.com/cat.png)')
  })
  it('is not offered for what a note can not show', async () => {
    for (const link of [
      '[Folio](https://example.com)',
      '[maps](maps.zip)',
      '[huge](huge.csv)',
      '[gone](gone.csv)',
      '[here](#there)',
      '[[note]]',
      '<https://example.com/cat.png>',
    ]) {
      const { button, close } = await tools(link, link)
      expect(button, link).toBeUndefined()
      await close()
    }
  })
})
