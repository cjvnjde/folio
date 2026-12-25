// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { asMarkdown, takenAsWritten } from './clipboard'
import { editorState } from './testState'

describe('pasted HTML', () => {
  it('is not all bold when it comes from Google Docs', () => {
    const wrap = (html: string) =>
      `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">${html}</b>`
    expect(asMarkdown(wrap('<p>One</p><p>Two <b>three</b></p>'))).toBe('One\n\nTwo **three**')
    expect(asMarkdown(wrap('<h1>Title</h1><ul><li>a</li></ul>'))).toBe('# Title\n\n-   a')
  })
  it('keeps the language of code and the first number of a list', () => {
    expect(asMarkdown('<pre><code class="hljs language-js">let a\n</code></pre>')).toBe('```js\nlet a\n```')
    expect(asMarkdown('<ol start="3"><li>c</li><li>d</li></ol>')).toBe('3.  c\n4.  d')
  })
  it('keeps web links and pictures, but no scripts, styles or local files', () => {
    const html =
      '<style>p {}</style><p onclick="a()"><a href="https://example.org">web</a> <a href="javascript:a()">code</a> ' +
      '<img src="file:///a.png" alt="local"></p><script>a()</script>'
    expect(asMarkdown(html)).toBe('[web](https://example.org) code local')
  })
  it('comes from the editor as the Markdown it already is', () => {
    expect(asMarkdown('<div class="cm-line">**a**</div>')).toBe('')
  })
  it('stays plain text when it is code from an editor, with its indentation', () => {
    const line = (text: string) => `<div><span style="color: #569cd6;">${text}</span></div>`
    const html =
      `<meta charset='utf-8'><div style="font-family: Menlo, monospace;white-space: pre;">` +
      `${line('function a_b() {')}${line('    return c_d * 2')}${line('}')}</div>`
    expect(asMarkdown(html)).toBe('')
    // Many pages wrap their lines this way, and their text is no code.
    expect(asMarkdown('<span style="white-space: pre-wrap">One <b>two</b></span>')).toBe('One **two**')
  })
})

describe('a place where text is taken as written', () => {
  it.each([
    ['```js\nlet a‸\n```', true],
    ['```\n‸\n```', true],
    ['---\ntitle: A‸\n---\n\nText', true],
    ['Some `co‸de` here', true],
    ['$$\nx‸\n$$', true],
    ['Text‸ and more', false],
    ['Some `code`‸ here', false],
    ['‸', false],
  ])('%s', (marked, written) => {
    const state = editorState(marked)
    expect(takenAsWritten(state, state.selection.main.from)).toBe(written)
  })
})
