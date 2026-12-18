import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown'
import { markdownSupport } from './markdown'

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
  it('continues a nested checked list as an unchecked task', () => {
    const doc = '- work\n  - [x] done'
    let state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdownSupport],
    })
    insertNewlineContinueMarkup({
      state,
      dispatch: (tr) => {
        state = tr.state
      },
    })
    expect(state.doc.toString()).toBe(doc + '\n  - [ ] ')
  })
})
