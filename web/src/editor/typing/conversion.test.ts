import { redo, undo } from '@codemirror/commands'
import type { EditorState, StateCommand, TransactionSpec } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { composing } from '../text/presentation'
import { apply, backspace, editorState, show, write } from '../testing/testState'
import { chooseLanguage, keepSymbols, withFormatting } from './conversion'
import { begun, settle } from './literal'

const typed = (keys: string, before = '‸') => show(write(editorState(before), keys))

function run(state: EditorState, command: StateCommand) {
  let next = state
  const done = command({ state, dispatch: (tr) => (next = tr.state) })
  return { done, state: next }
}
// Backspace as the editor has it: first what brings symbols back, then an ordinary one.
function back(state: EditorState) {
  const kept = run(state, keepSymbols)
  return kept.done ? kept.state : backspace(state)
}
const left = (state: EditorState, by: number) =>
  apply(state, { selection: { anchor: state.selection.main.head - by } })

const pairs = ['`', '**', '*', '~~', '==', '$']

describe('symbols that are typed in Live Preview', () => {
  it('format text with the last mark of a pair', () => {
    for (const mark of pairs) expect(typed(`a ${mark}x y${mark} b`)).toBe(`a ${mark}x y${mark} b‸`)
    expect(typed('(`x`), "**y**" *z*.')).toBe('(`x`), "**y**" *z*.‸')
    expect(typed('**a *b* `c`**')).toBe('**a *b* `c`**‸')
    expect(typed('***a***').replaceAll('\\', '')).toBe('***a***‸')
  })

  it('leave the text between the marks in its place, such as for a comment on it', () => {
    for (const mark of pairs) {
      const state = write(editorState('‸'), `a ${mark}x y z`)
      const last = state.update({ ...state.replaceSelection(mark), userEvent: 'input.type' })
      const all = withFormatting([last])
      const y = all.reduce((pos, tr) => tr.changes.mapPos(pos), state.doc.toString().indexOf('y'))
      expect(all).toHaveLength(2)
      expect(all[1].state.sliceDoc(y, y + 3)).toBe('y z')
    }
  })

  it('start a heading, a list, a task or a quote', () => {
    expect(typed('# a')).toBe('# a‸')
    expect(typed('### a')).toBe('### a‸')
    for (const mark of ['-', '*', '+']) expect(typed(`${mark} a`)).toBe('- a‸')
    expect(typed('1. a')).toBe('1. a‸')
    expect(typed('1) a')).toBe('1. a‸')
    expect(typed('[] a')).toBe('- [ ] a‸')
    expect(typed('[ ] a')).toBe('- [ ] a‸')
    expect(typed('[] a', '- ‸')).toBe('- [ ] a‸')
    expect(typed('> a')).toBe('> a‸')
    expect(typed('# ', '‸Title')).toBe('# ‸Title')
  })

  it('go on below code whose second fence is typed as well', () => {
    expect(typed('```b', '```js\na\n‸\n```\n\n')).toBe('```js\na\n```\n\nb‸')
    expect(typed('```b', '```\na\n‸\n```')).toBe('```\na\n```\n\nb‸')
    expect(typed('```b ', '```\na\n‸\n```\nText')).toBe('```\na\n```\nb ‸Text')
    expect(typed('```b', '> ```\n> a\n> ‸\n> ```')).toBe('> ```\n> a\n> ```\n\nb‸')
    const state = write(editorState('```\na\n‸\n```\n\n'), '```')
    expect(run(state, keepSymbols).done).toBe(false)
    expect(show(run(state, undo).state)).toBe('```\na\n‸\n```\n\n')
  })

  it('keep a new block apart from the text around it', () => {
    expect(typed('- a', 'Text\n‸')).toBe('Text\n\n- a‸')
    expect(typed('* a', 'Text\n‸')).toBe('Text\n\n- a‸')
    expect(typed('1. a', '> Text\n> ‸')).toBe('> Text\n>\n> 1. a‸')
    expect(typed('- a', '1. b\n   ‸')).toBe('1. b\n\n   - a‸')
    expect(typed('- ', 'Text\n‸more')).toBe('Text\n- ‸more')
    expect(typed('```', 'Text\n‸')).toBe('Text\n\n```\n‸\n```\n\n')
    expect(typed('---', 'Text\n‸')).toBe('Text\n\n---\n\n‸')
    expect(typed('---', 'a\n\n‸\n\nb')).toBe('a\n\n---\n‸\n\nb')
  })

  it('draw no line that could begin the properties', () => {
    const state = write(editorState('‸'), '---')
    expect(show(state)).toBe('***\n\n‸')
    expect(show(write(state, 'a'))).toBe('***\n\na‸')
    expect(typed('---', '‸\n\na\n\n---')).toBe('***\n‸\n\na\n\n---')
    expect(show(back(write(editorState('‸\n\na\n\n---'), '---')))).toBe('\\---‸\n\na\n\n---')
  })

  it('work in quotes, callouts and items', () => {
    expect(typed('- `a`', '> ‸')).toBe('> - `a`‸')
    expect(typed('# a', '> [!NOTE]\n> ‸')).toBe('> [!NOTE]\n> # a‸')
    expect(typed('```', '> a\n>\n> ‸')).toBe('> a\n>\n> ```\n> ‸\n> ```')
    expect(typed('**a**', '> [!NOTE] ‸')).toBe('> [!NOTE] **a**‸')
    expect(typed('> a', '> ‸')).toBe('> \\> a‸')
    expect(typed('# a', '- ‸')).toBe('- \\# a‸')
    expect(typed('```', '- a\n  ‸')).toBe('- a\n  ```\n  ‸\n  ```')
  })

  it('become an arrow or a sign between spaces', () => {
    expect(typed('-> a <- b => c <= d >= e != f ~= g +- h')).toBe('→ a ← b ⇒ c ≤ d ≥ e ≠ f ≈ g ± h‸')
    expect(typed('a->b x>=y')).toBe('a->b x>=y‸')
  })

  it('stay as they are when they mean nothing', () => {
    for (const text of ['$5 and $10', '$5-$10', '$5k–$10k', 'snake_case', 'git --help', '# ', 'a # b - c'])
      expect(show(write(editorState('a ‸'), text)).replaceAll('\\', '')).toBe(`a ${text}‸`)
    expect(typed('5*3*2')).toBe('5\\*3\\*2‸')
    // Before the digits, this could be an equation too.
    expect(typed('$5, or US$')).toBe('\\$5, or US$‸')
    expect(typed('$5 n$')).toBe('$5 n$‸')
    expect(typed('** a **').replaceAll('\\', '')).toBe('** a **‸')
    expect(typed('2024. a')).toBe('2024\\. a‸')
    expect(typed('**a!**b', '‸').replaceAll('\\', '')).toBe('**a!**b‸')
  })

  it('stay as they are in code, and in code whose end is missing', () => {
    expect(typed('- `a` -> ', '```\n‸\n```')).toBe('```\n- `a` -> ‸\n```')
    expect(typed('`a -> **b** ')).toBe('`a -> \\*\\*b\\*\\* ‸')
    expect(typed('`a -> **b**`')).toBe('`a -> **b**`‸')
  })

  it('do not cross other formatting', () => {
    expect(typed('*', 'a [*b](c.md) d‸').replaceAll('\\', '')).toBe('a [*b](c.md) d*‸')
  })

  it('leave Source and text from elsewhere alone', () => {
    expect(show(write(editorState('‸', { source: true }), '- `a` -> '))).toBe('- `a` -> ‸')
    const pasted = editorState('‸')
    const tr = pasted.update({ ...pasted.replaceSelection('a ->  '), userEvent: 'input.paste' })
    expect(withFormatting([tr])).toHaveLength(1)
  })

  it('keep the backslashes of an equation or of code, and no others', () => {
    expect(typed('$\\{a_1\\}$')).toBe('$\\{a_1\\}$‸')
    expect(typed('`a\\*b * c`')).toBe('`a\\*b * c`‸')
    expect(typed('`*a* <b>`')).toBe('`*a* <b>`‸')
  })
})

describe('a symbol that should stay a symbol', () => {
  const all = [...pairs.map((mark) => `a ${mark}x${mark}`), '# ', '- ', '1. ', '[] ', '> ', '```', '---']

  it('comes back with Backspace or undo, and stays', () => {
    for (const keys of [...all, 'a -> ']) {
      const formatted = write(editorState('‸'), keys)
      const plain = back(formatted)
      expect(plain.doc.toString().replaceAll('\\', '')).toBe(keys)
      expect(show(run(formatted, undo).state)).toBe(show(plain))
      expect(run(plain, redo).state.doc.toString()).toBe(formatted.doc.toString())
      expect(show(write(plain, ' b')).replaceAll('\\', '')).toBe(`${keys} b‸`)
    }
  })

  it('comes back only right after it changed', () => {
    const state = write(editorState('‸'), '`x`a')
    expect(show(back(state))).toBe('`x`‸')
    const moved = left(write(editorState('‸'), '**xy**'), 2)
    expect(run(moved, keepSymbols).done).toBe(false)
  })

  it('stays with a backslash in front of it', () => {
    for (const keys of [...all, 'a -> ']) {
      const at = keys.startsWith('a ') ? 2 : keys.startsWith('1') ? 1 : 0
      const state = write(editorState('‸'), keys.slice(0, at) + '\\' + keys.slice(at))
      expect(show(state).replaceAll('\\', '')).toBe(`${keys}‸`)
    }
  })

  it('is formatted when it is typed again', () => {
    for (const keys of all) {
      const formatted = write(editorState('‸'), keys)
      const again = write(back(back(formatted)), keys.at(-1)!)
      expect(show(again)).toBe(show(formatted))
    }
    for (const mark of pairs) {
      let state = back(write(editorState('‸'), `a ${mark}xy${mark}`))
      state = apply(state, { selection: { anchor: state.doc.toString().indexOf('xy') } })
      for (let i = 0; i < mark.length; i++) state = backspace(state)
      state = write(state, mark)
      expect(state.doc.toString()).toBe(`a ${mark}xy${mark}`)
      expect(back(state).doc.toString().replaceAll('\\', '')).toBe(`a ${mark}xy${mark}`)
    }
  })

  it('hides every backslash when it is typed in front of a plain one', () => {
    expect(typed('`', '‸a \\` b\\`')).toBe('\\`‸a \\` b\\`')
  })
})

describe('text from an input method', () => {
  // Accents and dead keys write like this, and so do most keyboards of phones.
  function compose(state: EditorState, ...steps: TransactionSpec[]) {
    state = apply(state, { effects: [composing.of(true), begun.of(null)] })
    for (const step of steps) state = apply(state, { ...step, userEvent: 'input.type.compose' })
    state = apply(state, { effects: composing.of(false) })
    return withFormatting([state.update(settle(state)!)]).at(-1)!.state
  }
  function each(state: EditorState, keys: string) {
    for (const key of keys) state = compose(state, state.replaceSelection(key))
    return state
  }

  it('gets the same formatting, and the same way back', () => {
    for (const mark of pairs) {
      const formatted = each(editorState('‸'), `a ${mark}x${mark}`)
      expect(show(formatted)).toBe(`a ${mark}x${mark}‸`)
      expect(show(back(formatted))).toBe(show(back(write(editorState('‸'), `a ${mark}x${mark}`))))
    }
    expect(show(each(editorState('‸'), '- a -> '))).toBe('- a → ‸')
    expect(show(each(editorState('‸'), '> a'))).toBe('> a‸')
  })

  it('stays text when it is no finished symbol', () => {
    expect(show(each(editorState('‸'), 'a %%b%%')).replaceAll('\\', '')).toBe('a %%b%%‸')
    expect(show(each(editorState('‸'), 'a <b')).replaceAll('\\', '')).toBe('a <b‸')
    expect(show(each(editorState('‸'), 'a %%b%%'))).toContain('\\')
  })

  it('can replace what it wrote before', () => {
    const state = editorState('‸')
    expect(
      show(
        compose(state, state.replaceSelection('´'), {
          changes: { from: 0, to: 1, insert: 'é' },
          selection: { anchor: 1 },
        }),
      ),
    ).toBe('é‸')
  })

  it('leaves Vim and changes from elsewhere alone', () => {
    const state = editorState('‸')
    expect(show(apply(state, { ...state.replaceSelection('# a'), userEvent: 'input.type.compose' }))).toBe(
      '# a‸',
    )
    expect(settle(state)).toBeNull()
  })
})

describe('the language of new code', () => {
  it('is the first word, with Enter', () => {
    const { done, state } = run(write(editorState('‸'), '```python'), chooseLanguage)
    expect(done).toBe(true)
    expect(show(state)).toBe('```python\n‸\n```\n\n')
    expect(run(write(state, 'go'), chooseLanguage).done).toBe(false)
    expect(run(run(state, undo).state, chooseLanguage).done).toBe(false)
    expect(show(run(state, undo).state)).toBe('```\npython‸\n```\n\n')
    expect(show(run(write(editorState('‸'), '```Go'), chooseLanguage).state)).toBe('```go\n‸\n```\n\n')
    expect(show(run(write(editorState('> ‸'), '```ts'), chooseLanguage).state)).toBe('> ```ts\n> ‸\n> ```')
  })

  it('is no other word, and only at the start of new code', () => {
    expect(run(write(editorState('‸'), '```hello'), chooseLanguage).done).toBe(false)
    expect(run(write(editorState('‸'), '```'), chooseLanguage).done).toBe(false)
    expect(run(write(editorState('‸'), '```ls'), chooseLanguage).done).toBe(false)
    expect(run(write(editorState('```\n‸\n```'), 'python'), chooseLanguage).done).toBe(false)
    expect(run(write(editorState('‸'), '```a\npython'), chooseLanguage).done).toBe(false)
  })
})
