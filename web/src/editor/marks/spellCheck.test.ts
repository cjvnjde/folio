// @vitest-environment jsdom
import { act } from 'react'
import { undo } from '@codemirror/commands'
import { StateEffect } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'
import type { Session } from '../../session/session'
import { OwnWords } from '../../spelling/ownWords'
import type { SpellChecker } from '../../spelling/spellChecker'
import { checkedWord, spellCheck } from './spelling'
import { openEditor } from '../testing/testMount'
import { openNote, settled } from '../testing/testNote'

// Own words stay here: there is no server.
vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))

// Stands in for the dictionaries: every word with a "z" is wrong, and all are known at once.
function dictionary() {
  const own = new OwnWords({ trusted: false } as Session)
  const asked: string[] = []
  const checker = {
    own,
    watch: (update: () => void) => own.watch(update),
    isRight(word: string) {
      asked.push(word)
      return own.has(word) || !word.includes('z')
    },
    suggested: (word: string) => [word.replaceAll('z', 's')],
    suggest: async (word: string) => [word.replaceAll('z', 's')],
  }
  return { asked, spelling: checker as unknown as SpellChecker }
}
const marked = ({ contentDOM }: { contentDOM: HTMLElement }) =>
  Array.from(contentDOM.querySelectorAll('.folio-misspelled'), (mark) => mark.textContent)

describe('Folio’s own check', () => {
  it('marks what is language, and nothing else', async () => {
    const note = `---
status: azz
---
Zebraz are "rozez" and \`codez\` #tagz [linkz](https://zite.example) [[Notez]] $mathz$ &zwnj;

**Boldz** _emphaziz_ ~~strikez~~ ==markz== and[^notez] ha**lz**f <b>htmlz</b>

namez.ts /uzr/bin ./uzr me@zite.example @zoe foo_barz 2zd ZDF ZDFs CodeMirrorz z a/b/z and/orz

[^notez]: Footz text

\`\`\`
fencez
\`\`\`
`
    const { asked, spelling } = dictionary()
    const { view, update, close } = await openEditor(note, { spelling, source: true })
    const wrong = 'Zebraz rozez linkz Boldz emphaziz strikez markz htmlz orz Footz'.split(' ')
    expect(marked(view)).toEqual(wrong)
    expect(asked).not.toContain('fencez')
    // The browser leaves the lines alone, or there would be two marks.
    expect(view.contentDOM.querySelectorAll('.cm-line:not([spellcheck=false])')).toHaveLength(0)

    await update({ spelling: 'browser' })
    expect(marked(view)).toEqual([])
    expect(view.contentDOM.spellcheck || view.contentDOM.getAttribute('spellcheck')).toBeTruthy()
    await update({ spelling: 'off' })
    expect(view.contentDOM.getAttribute('spellcheck')).toBe('false')
    // The preview draws the HTML itself.
    await update({ spelling, source: false })
    expect(marked(view)).toEqual(wrong.filter((word) => word !== 'htmlz'))
    await close()
  })

  it('marks the wrong part of a word with hyphens, and knows the ones that are right as a whole', async () => {
    const { spelling } = dictionary()
    const isRight = spelling.isRight.bind(spelling)
    spelling.isRight = (word) => word === 'viz-à-viz' || isRight(word)
    const { view, close } = await openEditor('A well-knownz thing, viz-à-viz JSON-bazed', { spelling })
    expect(marked(view)).toEqual(['knownz', 'bazed'])
    await close()
  })

  it('waits with a word until it is typed', async () => {
    const { spelling } = dictionary()
    const editor = await openEditor('One ', { spelling })
    const { view } = editor
    const type = (insert: string) =>
      editor.do(() => {
        const { head } = view.state.selection.main
        const selection = { anchor: head + insert.length }
        view.dispatch({ changes: { from: head, insert }, selection, userEvent: 'input.type' })
      })
    await editor.do(() => view.dispatch({ selection: { anchor: 4 } }))
    await type('wo')
    await type('rz')
    expect(marked(view)).toEqual([])
    await type(' ')
    expect(marked(view)).toEqual(['worz'])
    await editor.do(() => view.dispatch({ selection: { anchor: 6 } }))
    await type('d')
    expect(marked(view)).toEqual([])
    await editor.do(() => view.dispatch({ selection: { anchor: 0 } }))
    expect(marked(view)).toEqual(['wodrz'])
    await editor.close()
  })

  it('knows the word at a place', async () => {
    const { spelling } = dictionary()
    const { view, close } = await openEditor('The rozez grow', { spelling })
    const at = (pos: number) => checkedWord(view.state, pos, spelling)
    expect(at(6)).toEqual({ from: 4, to: 9, text: 'rozez', own: undefined })
    expect(at(1)).toBeUndefined()
    await act(async () => spelling.own.add('rozez'))
    expect(marked(view)).toEqual([])
    expect(at(6)).toEqual({ from: 4, to: 9, text: 'rozez', own: 'rozez' })
    await close()
  })

  it('marks the words in the cells of a table', async () => {
    const highlights = new Map<string, Set<Range>>()
    vi.stubGlobal('Highlight', Set)
    Object.assign(CSS, { highlights })
    const { spelling } = dictionary()
    const table = '| Namez | B |\n| --- | --- |\n| **bold** rozez | `codez` |\n\nText'
    const { view } = await openNote(table)
    view.dispatch({ effects: StateEffect.appendConfig.of(spellCheck(spelling)) })
    const cells = () => Array.from(highlights.get('folio-misspelled') ?? [], String)
    await vi.waitFor(() => expect(cells()).toEqual(['Namez', 'rozez']))
    view.dispatch({ changes: { from: 2, to: 7, insert: 'Name' } })
    await settled()
    await vi.waitFor(() => expect(cells()).toEqual(['rozez']))
  })
})

describe('the menu', () => {
  const run = (action: () => unknown) =>
    act(async () => {
      action()
      for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame)
    })
  const items = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role=menuitem]'), (item) => item.textContent.trim())
  async function rightClick(text: string, spelling: SpellChecker) {
    const editor = await openEditor(text, { spelling })
    const { view } = editor
    // jsdom has no layout: every click is on the second word.
    view.posAtCoords = () => 5
    const open = () => {
      const click = new MouseEvent('contextmenu', { button: 2, bubbles: true, cancelable: true })
      return run(() => view.contentDOM.querySelector('.cm-line')!.dispatchEvent(click))
    }
    const pick = (name: string) =>
      run(() => {
        const all = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
        all.find((item) => item.textContent.trim() === name)!.click()
      })
    await open()
    return { ...editor, open, pick }
  }

  it('corrects a word in one step that can be undone', async () => {
    const { spelling } = dictionary()
    const { view, saved, pick, close, do: change } = await rightClick('The rozez grow', spelling)
    expect(items().slice(0, 3)).toEqual(['roses', 'Add to dictionary', 'Attach files…'])
    await pick('roses')
    expect(saved()).toBe('The roses grow')
    expect(view.state.selection.main.head).toBe(9)
    await change(undo)
    expect(saved()).toBe('The rozez grow')
    await close()
  })
  it('adds a word to the dictionary, and removes it again', async () => {
    const { spelling } = dictionary()
    const { view, open, pick, close } = await rightClick('The Rozez’s grow', spelling)
    await pick('Add to dictionary')
    expect(marked(view)).toEqual([])
    await open()
    expect(items()[0]).toBe('Remove from dictionary')
    await pick('Remove from dictionary')
    expect(marked(view)).toEqual(['Rozez’s'])
    await close()
  })
  it('has nothing about a word that is right', async () => {
    const { close } = await rightClick('The roses grow', dictionary().spelling)
    expect(items()[0]).toBe('Attach files…')
    await close()
  })
})
