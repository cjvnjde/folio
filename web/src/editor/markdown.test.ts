import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { formatSelection } from './format'
import { continueMarkdown, markdownSupport } from './markdown'

// These ranges determine which characters may turn into interactive widgets.
function spans(text: string) {
  const links: string[] = [],
    embeds: string[] = [],
    formulas: string[] = []
  markdownSupport.language.parser.parse(text).iterate({
    enter(node) {
      if (node.name === 'Wiki') links.push(text.slice(node.from, node.to))
      if (node.name === 'WikiEmbed') embeds.push(text.slice(node.from, node.to))
      if (node.name === 'InlineMath' || node.name === 'DisplayMath')
        formulas.push(text.slice(node.from, node.to))
    },
  })
  return { links, embeds, formulas }
}

describe('live Markdown', () => {
  it('keeps YAML, escapes, comments and code examples inert without losing nearby aliases or image sizes', () => {
    const text =
      '---\ntitle: [[private]]\n---\n\n\\[[escape]] `[[sample]]` %% [[comment]] %% [[Guide#Steps|read]]\n\n' +
      '```text\n![[sample.png]]\n```\n\n![[photo.jpg|480]]'
    expect(spans(text)).toEqual({
      links: ['[[Guide#Steps|read]]'],
      embeds: ['![[photo.jpg|480]]'],
      formulas: [],
    })
  })
  it('separates display math from nearby monetary values and inline math', () => {
    const text = 'It costs $5 or $7. Evaluate $x^2$.\n\n$$\n\\frac{1}{2}\n$$\n\nafter'
    expect(spans(text).formulas).toEqual(['$x^2$', '$$\n\\frac{1}{2}\n$$'])
  })
  it.each([
    ['- work\n  - [x] done', '- work\n  - [x] done\n  - [ ] '],
    ['[] first', '[] first\n[] '],
    ['[ ] first\n[x] second', '[ ] first\n[x] second\n[ ] '],
    ['- [] first', '- [] first\n- [] '],
    ['[x] first\n[ ] ', '[x] first\n'],
    ['- [ ] first\n- [ ] ', '- [ ] first\n'],
    ['1. first', '1. first\n2. '],
  ])('continues or exits a list without rewriting its existing markers: %s', (doc, expected) => {
    let state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdownSupport],
    })
    continueMarkdown({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.doc.toString()).toBe(expected)
  })

  it('keeps task shorthand in code and bracketed link labels literal', () => {
    const doc = '```\n[] sample\n```\n\n[x](https://example.com)\n\n[] real'
    const tasks: string[] = []
    markdownSupport.language.parser.parse(doc).iterate({
      enter(node) {
        if (node.name === 'TaskShorthand') tasks.push(doc.slice(node.from, node.to))
      },
    })
    expect(tasks).toEqual(['[]'])
  })

  it('toggles underline around a formatted selection without losing inner syntax', () => {
    const initial = EditorState.create({
      doc: '**one** two',
      selection: { anchor: 0, head: 7 },
      extensions: [markdownSupport],
    })
    const underlined = initial.update(formatSelection(initial, 'underline')).state
    expect(underlined.doc.toString()).toBe('<u>**one**</u> two')
    const plain = underlined.update(formatSelection(underlined, 'underline')).state
    expect(plain.doc.toString()).toBe('**one** two')
    expect(plain.sliceDoc(plain.selection.main.from, plain.selection.main.to)).toBe('**one**')
  })

  it('turns indented tasks into numbered lines and skips the next unselected line', () => {
    const doc = '  - [x] one\n  - [ ] two\nnext'
    const state = EditorState.create({ doc, selection: { anchor: 0, head: doc.indexOf('next') } })
    const result = state.update(formatSelection(state, 'number')).state
    expect(result.doc.toString()).toBe('  1. one\n  2. two\nnext')
  })
})
