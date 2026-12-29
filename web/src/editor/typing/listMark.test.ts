// @vitest-environment jsdom
import { undo } from '@codemirror/commands'
import { describe, expect, it } from 'vitest'
import { openEditor, pressKey } from '../testing/testMount'
import { show, type as write } from '../testing/testState'

/** The note after these keys. "‸" marks the caret. A key that is one character is typed. */
async function press(marked: string, ...keys: string[]) {
  const editor = await openEditor(marked.replace('‸', ''))
  const { view } = editor
  await editor.do(() => view.dispatch({ selection: { anchor: marked.indexOf('‸') } }))
  const seen: string[] = []
  for (const name of keys) {
    await editor.do(() => {
      const key = name.split('-').at(-1)!
      const held = { ctrlKey: name.includes('Ctrl-'), shiftKey: name.includes('Shift-') }
      if (name === 'undo') undo(view)
      else if (key.length === 1) view.setState(write(view.state, key))
      else pressKey(view, key, held)
    })
    seen.push(show(view.state))
  }
  await editor.close()
  return seen
}
const last = async (marked: string, ...keys: string[]) => (await press(marked, ...keys)).at(-1)

describe('the caret in front of the mark of a list item', () => {
  it.each([
    ['a checkbox', 'up\n- [ ] ‸one', 'up\n‸- [ ] one'],
    ['a done checkbox', 'up\n- [x] ‸one', 'up\n‸- [x] one'],
    ['an empty checkbox', 'up\n- [ ] ‸', 'up\n‸- [ ] '],
    ['a checkbox without a bullet', 'up\n\n[] ‸one', 'up\n\n‸[] one'],
    ['a bullet', 'up\n- ‸one', 'up\n‸- one'],
    ['a number', 'up\n1. ‸one', 'up\n‸1. one'],
    ['a nested item', '- up\n  - [ ] ‸one', '- up\n  ‸- [ ] one'],
    ['an item in a quote', '> up\n> - ‸one', '> up\n> ‸- one'],
    ['an item that starts in bold', 'up\n- **‸one**', 'up\n‸- **one**'],
  ])('stops before %s, and then goes to the line above', async (_name, from, before) => {
    const above = from.replace('‸', '').replace('up', 'up‸')
    const seen = await press(from, 'ArrowLeft', 'ArrowLeft')
    expect(seen[0]).toBe(before)
    if (!from.includes('\n\n')) expect(seen[1]).toBe(above)
  })

  it('goes on to the text, from the front and from the line above', async () => {
    expect(await last('up\n‸- [ ] one', 'ArrowRight')).toBe('up\n- [ ] ‸one')
    expect(await last('- up\n  ‸- [ ] one', 'ArrowRight')).toBe('- up\n  - [ ] ‸one')
    expect(await last('up‸\n- [ ] one', 'ArrowRight')).toBe('up\n- [ ] ‸one')
  })

  it('keeps the caret out of the space behind the mark of an item in a quote', async () => {
    expect(await press('> - one\n> - two‸', 'Home', 'x')).toEqual(['> - one\n> - ‸two', '> - one\n> - x‸two'])
    expect(await last('> 1. one‸\n> 2. two', 'Delete')).toBe('> 1. one‸two')
    expect(await last('> - one\n>   - two‸', 'Home', 'x')).toBe('> - one\n>   - x‸two')
  })

  it('takes Home to the text first', async () => {
    expect(await press('- [ ] one‸', 'Home', 'Home', 'Home')).toEqual([
      '- [ ] ‸one',
      '‸- [ ] one',
      '‸- [ ] one',
    ])
  })

  it('stops there too when it goes by words', async () => {
    expect(await press('up on\n- [ ] ‸one', 'Ctrl-ArrowLeft', 'Ctrl-ArrowLeft')).toEqual([
      'up on\n‸- [ ] one',
      'up ‸on\n- [ ] one',
    ])
  })

  it('passes the hidden marker of a heading or a quote when it goes by words', async () => {
    expect(await last('up on\n# ‸one', 'Ctrl-ArrowLeft')).toBe('up ‸on\n# one')
    expect(await last('up on\n> ‸one', 'Ctrl-ArrowLeft')).toBe('up ‸on\n> one')
    expect(await last('up on\n# ‸one', 'Ctrl-Shift-ArrowLeft')).toBe('up ‸on\n# ‸one')
    expect(await last('# ‸one', 'Ctrl-ArrowLeft')).toBe('# ‸one')
    expect(await last('# ‸one', 'Ctrl-Shift-ArrowLeft')).toBe('# ‸one')
  })

  it('writes behind the mark', async () => {
    expect(await last('up\n‸- [ ] one', 'x')).toBe('up\n- [ ] x‸one')
    expect(await last('- up\n  ‸- one', 'x')).toBe('- up\n  - x‸one')
  })

  it('leaves headings and quotes as they were, which show no mark', async () => {
    expect(await last('up\n# ‸one', 'ArrowLeft')).toBe('up‸\n# one')
    expect(await last('up\n\n> ‸one', 'ArrowLeft')).toBe('up\n‸\n> one')
  })
})

describe('Backspace in front of the mark of a list item', () => {
  it('removes an empty line above and keeps the item', async () => {
    expect(await last('\n‸- [ ] one', 'Backspace')).toBe('‸- [ ] one')
    expect(await last('- up\n\n  ‸- [ ] one', 'Backspace')).toBe('- up\n  ‸- [ ] one')
    expect(await last('\n‸- [ ] one', 'Backspace', 'undo')).toBe('\n‸- [ ] one')
  })

  it('joins the text to a line above that has some', async () => {
    expect(await last('up\n‸- [ ] one', 'Backspace')).toBe('up‸one')
    expect(await last('- up\n  ‸- one', 'Backspace')).toBe('- up‸one')
  })

  it('goes to a block above and does not break it', async () => {
    expect(await last('![a](a.png)\n‸- one', 'Backspace')).toBe('![a](a.png)‸\n- one')
    expect(await last('```js\na\n```\n‸- one', 'Backspace')).toBe('```js\na‸\n```\n- one')
  })

  it('does nothing on the first line, and still takes the mark from the text', async () => {
    expect(await last('‸- [ ] one', 'Backspace')).toBe('‸- [ ] one')
    expect(await last('- [ ] ‸one', 'Backspace')).toBe('‸one')
  })
})

describe('Backspace on an empty first line', () => {
  it('removes the line', async () => {
    expect(await last('‸\n- [ ] one', 'Backspace')).toBe('‸- [ ] one')
    expect(await last('‸\none', 'Backspace')).toBe('‸one')
    expect(await last('‸\n\none', 'Backspace')).toBe('‸\none')
    expect(await last('‸', 'Backspace')).toBe('‸')
  })
})

describe('Enter in front of the mark of a list item', () => {
  it('adds an empty line above', async () => {
    expect(await last('‸- [ ] one', 'Enter')).toBe('\n‸- [ ] one')
    expect(await last('- up\n  ‸- one', 'Enter')).toBe('- up\n\n  ‸- one')
    expect(await last('> ‸- one', 'Enter')).toBe('> \n> ‸- one')
    expect(await last('- [ ] ‸one', 'Enter')).toBe('- [ ]\n- [ ] ‸one')
  })
})
