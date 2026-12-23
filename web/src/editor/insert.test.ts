import { afterEach, describe, expect, it, vi } from 'vitest'
import type { EditorState, TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { insertBlock, linkPicture, pictureName } from './insert'
import { apply, editorState, show } from './testState'

describe('the name of a generated picture', () => {
  it('comes from the first words of the prompt', () => {
    expect(pictureName('  A red canoe,\nat dawn. ')).toBe('A red canoe, at dawn')
    expect(pictureName('Озеро на світанку')).toBe('Озеро на світанку')
    expect(pictureName('A misty alpine lake at sunrise with a red canoe tied to a wooden dock')).toBe(
      'A misty alpine lake at sunrise with a red canoe tied to a',
    )
  })

  it('is a valid file name', () => {
    expect(pictureName('../notes: a/b\\c #1 [draft]?')).toBe('notes a b c 1 draft')
    expect(pictureName('x'.repeat(90))).toBe('x'.repeat(60))
    expect(pictureName('🎨 …')).toBe('Generated image')
  })
})

describe('a picture from a link', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is named after the video', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ title: 'Lake [4K]\n at  dawn' }),
    )
    expect(await linkPicture(' youtu.be/aqz-KE-bpKQ?t=5 ')).toBe(
      '![Lake \\[4K\\] at dawn](https://youtu.be/aqz-KE-bpKQ?t=5)',
    )
  })

  it('needs a web address', async () => {
    for (const text of ['a red canoe', 'canoe.md', 'javascript:alert(1)', 'https://'])
      await expect(linkPicture(text), text).rejects.toThrow('Enter a web address')
    await expect(linkPicture('https://me:secret@example.org/a.png')).rejects.toThrow('password')
  })
})

describe('a new block', () => {
  function insert(text: string, kind: Parameters<typeof insertBlock>[1] = 'divider') {
    let state: EditorState = editorState(text)
    const view = {
      get state() {
        return state
      },
      dispatch: (spec: TransactionSpec) => (state = apply(state, spec)),
      focus() {},
    } as unknown as EditorView
    insertBlock(view, kind)
    return show(state)
  }

  it('goes below the line with the caret, with blank lines around it', () => {
    expect(insert('on‸e\ntwo')).toBe('one\n\n---\n\n‸\ntwo')
    expect(insert('one\n\n‸')).toBe('one\n\n---\n\n‸')
  })
  it('goes below code and tables, also those in a list or a quote', () => {
    expect(insert('```\na‸\nb\n```')).toBe('```\na\nb\n```\n\n---\n\n‸')
    expect(insert('- one\n  ```\n  a‸\n  b\n  ```')).toBe('- one\n  ```\n  a\n  b\n  ```\n\n---\n\n‸')
    expect(insert('> ```\n> a‸\n> b\n> ```')).toBe('> ```\n> a\n> b\n> ```\n\n---\n\n‸')
  })
})
