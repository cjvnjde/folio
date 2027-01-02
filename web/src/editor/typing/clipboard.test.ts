// @vitest-environment jsdom
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { markdownSupport } from '../../markdown/grammar'
import { asMarkdown, clipboard, takenAsWritten } from './clipboard'
import { editorState, show, type } from '../testing/testState'
import { buffer } from '../text/buffer'
import { workspace, type Workspace } from '../text/presentation'
import type { EditorProps } from '../types'

describe('pasted HTML', () => {
  it('is not all bold when it comes from Google Docs', () => {
    const wrap = (html: string) =>
      `<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">${html}</b>`
    expect(asMarkdown(wrap('<p>One</p><p>Two <b>three</b></p>'))).toBe('One\n\nTwo **three**')
    expect(asMarkdown(wrap('<h1>Title</h1><ul><li>a</li></ul>'))).toBe('# Title\n\n- a')
  })
  it('keeps the language of code and the first number of a list', () => {
    expect(asMarkdown('<pre><code class="hljs language-js">let a\n</code></pre>')).toBe('```js\nlet a\n```')
    expect(asMarkdown('<ol start="3"><li>c</li><li>d</li></ol>')).toBe('3. c\n4. d')
  })
  it('keeps web links and pictures, but no scripts, styles or local files', () => {
    const html =
      '<style>p {}</style><p onclick="a()"><a href="https://example.org">web</a> <a href="javascript:a()">code</a> ' +
      '<img src="file:///a.png" alt="local"></p><script>a()</script>'
    expect(asMarkdown(html)).toBe('[web](https://example.org) code local')
  })
  it('keeps raised and lowered text, also with characters that mark something in Markdown', () => {
    expect(asMarkdown('10<sup>-5</sup> H<sub>2</sub>O')).toBe('10<sup>-5</sup> H<sub>2</sub>O')
    expect(asMarkdown('a<sup>*</sup> 2<sup><i>n</i></sup>')).toBe('a<sup>&#42;</sup> 2<sup>n</sup>')
    expect(asMarkdown('x<sup><a href="https://e.org/#n">1</a></sup>')).toBe('x[1](https://e.org/#n)')
  })
  it('keeps the characters that Folio or HTML would take for more', () => {
    expect(asMarkdown('a &lt;name&gt; &amp;amp; {{b}} == %% 3 &lt; 4')).toBe(
      'a \\<name> \\&amp; \\{{b}} \\== \\%% 3 < 4',
    )
    expect(asMarkdown('snake_case https://e.org/a_b_c')).toBe('snake\\_case https://e.org/a_b_c')
  })
  it('writes lists as Folio does, with the boxes of tasks', () => {
    expect(asMarkdown('<ul><li>a<ol><li>b</li></ol></li><li><p>c</p><p>d</p></li></ul>')).toBe(
      '- a\n  1. b\n- c\n\n  d',
    )
    const box = (checked = '') => `<input type="checkbox"${checked}>`
    expect(asMarkdown(`<ul><li>${box(' checked')} a</li><li>${box()} b</li></ul>`)).toBe('- [x] a\n- [ ] b')
  })
  it('nests a list that stands beside its item, as some programs write it', () => {
    expect(asMarkdown('<ol><li>a</li><ol><li>b</li></ol><li>c</li></ol>')).toBe('1. a\n   1. b\n2. c')
  })
  it('keeps a heading on one line', () => {
    expect(asMarkdown('<h2>One<br>two</h2><p>three</p>')).toBe('## One two\n\nthree')
  })
  it('keeps marked text, and links around a card', () => {
    expect(asMarkdown('a <mark>b</mark>')).toBe('a ==b==')
    expect(asMarkdown('a <mark style="background:#dcebff">b</mark> <mark>c</mark>')).toBe(
      'a <mark style="background:#dcebff">b</mark> ==c==',
    )
    expect(
      asMarkdown('a <span style="color:#c43343">red</span> and <span style="color:#111111">dark</span>'),
    ).toBe('a <span style="color:#c43343">red</span> and dark')
    expect(asMarkdown('<div align="center"><p>One</p><p>Two</p></div>')).toBe(
      '<div align="center">\n\nOne\n\nTwo\n\n</div>',
    )
    expect(asMarkdown('<p align="right">Signed</p>')).toBe('<div align="right">\n\nSigned\n\n</div>')
    expect(asMarkdown('<a href="https://e.org"><h3>Card</h3><p>text</p></a>')).toBe(
      '### [Card](https://e.org)\n\ntext',
    )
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

describe('a pasted table', () => {
  const table = (...rows: string[][]) =>
    `<table>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</table>`
  it('is a table, with its first row as the header', () => {
    expect(asMarkdown(table(['name', 'price'], ['Tea', '2.5']))).toBe(
      '| name | price |\n| --- | --- |\n| Tea | 2.5 |',
    )
    const html =
      '<table><thead><tr><th>name</th><th>price</th></tr></thead><tbody><tr><td>Tea</td><td>2.5</td></tr></tbody></table>'
    expect(asMarkdown(html)).toBe('| name | price |\n| --- | --- |\n| Tea | 2.5 |')
    expect(asMarkdown(`<p>Before</p>${table(['a', 'b'])}<p>After</p>`)).toBe(
      'Before\n\n| a | b |\n| --- | --- |\n\nAfter',
    )
  })
  it('keeps the lines of a cell, a "|" in it and what the cell marks', () => {
    expect(asMarkdown(table(['a|b', '<b>c</b>'], ['one<br>two', '<p>three</p><p>four</p>']))).toBe(
      '| a\\|b | **c** |\n| --- | --- |\n| one<br>two | three<br>four |',
    )
  })
  it('has as many cells in every row', () => {
    expect(asMarkdown(table(['a', 'b', 'c'], ['d'], ['', 'e']))).toBe(
      '| a | b | c |\n| --- | --- | --- |\n| d |  |  |\n|  | e |  |',
    )
  })
  it('has no more columns than cells, however many one of them covers', () => {
    const html = '<table><tr><td colspan="99">a</td></tr><tr><td>b</td><td align="right">c</td></tr></table>'
    expect(asMarkdown(html)).toBe('| a |  |\n| --- | ---: |\n| b | c |')
  })
  it('is text when it has one cell, which is what copying a cell gives', () => {
    expect(asMarkdown(table(['Tea']))).toBe('Tea')
  })
  it('is no table when it is the layout of a page, with a table in it', () => {
    expect(asMarkdown(table([table(['a', 'b']), 'c']))).toBe('| a | b |\n| --- | --- |\n\nc')
  })
  it('is read from what a spreadsheet copies', () => {
    const html =
      '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta name=ProgId content=Excel.Sheet>' +
      '<style><!--td {padding:0px; mso-number-format:General;}--></style></head><body>' +
      '<table border=0 cellpadding=0 cellspacing=0 width=174><col width=87 span=2><!--StartFragment-->' +
      '<tr height=21><td height=21 width=87>name</td><td width=87>price</td></tr>' +
      '<tr height=21><td height=21>Tea</td><td align=right>2.5</td></tr><!--EndFragment--></table></body></html>'
    expect(asMarkdown(html)).toBe('| name | price |\n| --- | --- |\n| Tea | 2.5 |')
  })
})

describe('pasted styles', () => {
  it('become one when they are the same and side by side', () => {
    expect(asMarkdown('<p><b>a</b><strong>b</strong> <b>c</b></p>')).toBe('**ab** **c**')
    expect(asMarkdown('<p><b>a<i>b</i></b><b><i>c</i></b></p>')).toBe('**a*bc***')
  })
  it('end before punctuation that a word touches', () => {
    expect(asMarkdown('<p><b>Note:</b>text</p>')).toBe('**Note**:text')
    expect(asMarkdown('<p>a<b><i>(b)</i></b><span>c</span></p>')).toBe('a(***b***)c')
    expect(asMarkdown('<p><b>Note:</b> text <i>a!</i><br>b</p>')).toBe('**Note:** text *a!*  \nb')
  })
})

describe('pasted lines', () => {
  const pasted = (marked: string, text: string) => show(type(editorState(marked), text, 'input.paste'))

  it('stay in the quote or callout around them', () => {
    expect(pasted('> [!TIP] T\n> a‸\n> c', 'x\n\ny')).toBe('> [!TIP] T\n> ax\n>\n> y‸\n> c')
    expect(pasted('> ‸', '- a\n- b')).toBe('> - a\n> - b‸')
    expect(pasted('> a‸', 'x\n')).toBe('> ax\n> ‸')
    expect(pasted('> ```\n> ‸\n> ```', 'a\n  b')).toBe('> ```\n> a\n>   b‸\n> ```')
    expect(pasted('> [!TIP] ‸', 'x\ny')).toBe('> [!TIP] x y‸')
  })
  it('stay in the list item around them', () => {
    expect(pasted('1. a\n2. ‸\n3. b', 'x\n\ny')).toBe('1. a\n2. x\n\n   y‸\n3. b')
    expect(pasted('> - a‸', 'x\n\ny')).toBe('> - ax\n>\n>   y‸')
    expect(pasted('- ‸\n- b', '```\nx\n```')).toBe('- ```\n  x\n  ```‸\n- b')
    expect(pasted('- a\n  ‸', '- x\n- y')).toBe('- a\n  - x\n  - y‸')
    expect(pasted('- a ‸b', 'x\n')).toBe('- a x\n  ‸b')
    // A line break at the end leaves it.
    expect(pasted('- a‸', 'x\n')).toBe('- ax\n‸')
  })
  it('stay in the code of an item', () => {
    const code = (text: string) => `- a\n  \`\`\`\n  ${text}\n  \`\`\`\n\nb`
    expect(pasted(code('x‸'), '1\ny')).toBe(code('x1\n  y‸'))
    expect(pasted(code('x‸'), '1\n')).toBe(code('x1\n  ‸'))
    // It was copied from there.
    expect(pasted(code('x‸'), '1\n  y')).toBe(code('x1\n  y‸'))
  })
  it('are items of the same list when they are of the same kind', () => {
    expect(pasted('- a\n  - b‸', '- x\n- y')).toBe('- a\n  - b- x\n  - y‸')
    expect(pasted('1. a‸\n2. b', '- x\n- y')).toBe('1. a- x\n   - y‸\n2. b')
  })
  it('that were copied from a quote get no second mark', () => {
    expect(pasted('> ‸', 'a\n> b')).toBe('> a\n> b‸')
    expect(pasted('> ‸', '> a\n> b')).toBe('> a\n> b‸')
  })
  it('count on in a numbered list', () => {
    expect(pasted('1. a\n2. ‸\n3. b', '1. x\n2. y')).toBe('1. a\n2. x\n3. y‸\n4. b')
    expect(pasted('> 8. a\n> 9. ‸', '1. x\n2. y\n   - z')).toBe('> 8. a\n> 9. x\n> 10. y\n>     - z‸')
    // Not in a list that doesn't count, and not in one that starts with them.
    expect(pasted('1. a\n1. ‸', '1. x\n2. y')).toBe('1. a\n1. x\n2. y‸')
    expect(pasted('1. ‸', '3. x\n4. y')).toBe('3. x\n4. y‸')
  })
  it('bring their own markers to an empty item or heading', () => {
    expect(pasted('- ‸', '- a\n  - b')).toBe('- a\n  - b‸')
    expect(pasted('- x\n  - [ ] ‸', '- [ ] a\n- [ ] b')).toBe('- x\n  - [ ] a\n  - [ ] b‸')
    expect(pasted('> 1. ‸', '1. a\n2. b')).toBe('> 1. a\n> 2. b‸')
    expect(pasted('# ‸', '## a')).toBe('## a‸')
    expect(pasted('- ‸', 'a')).toBe('- a‸')
    expect(pasted('```\n- ‸\n```', '- a')).toBe('```\n- - a‸\n```')
  })
})

it('lets files arrive where their place is by then', async () => {
  let uploaded = (_: string) => {}
  const onFiles = () => new Promise<string>((resolve) => (uploaded = resolve))
  const props = { onFiles, onError: vi.fn(), doc: { path: 'Note.md' }, entries: [] } as unknown as EditorProps
  const { extension, upload } = clipboard(() => props)
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: 'One\n\nTwo', extensions: [markdownSupport, extension] }),
  })
  onTestFinished(() => view.destroy())
  const arrive = vi.fn()
  const done = upload(view, [new File([''], 'a.pdf')], { from: 5, to: 8 }, arrive)
  view.dispatch({ changes: { from: 0, insert: 'New ' } })
  uploaded('[a](a.pdf)')
  await done
  expect(arrive).toHaveBeenCalledExactlyOnceWith('[a](a.pdf)', { from: 9, to: 12 })
  expect(view.state.doc.toString()).toBe('New One\n\nTwo')
})

describe('files of a note that is left before they are stored', () => {
  /** Adds a file to a note, leaves it, and gives the note once the file is there. */
  async function leave(editNote: (id: string, change: (text: string) => string) => Promise<never>) {
    let store = (_: string) => {}
    const onFiles = () => new Promise<string>((resolve) => (store = resolve))
    const onError = vi.fn()
    const props = { onFiles, onError, editNote, doc: { id: 'note', path: 'Note.md' }, entries: [] }
    const given = () => props as unknown as EditorProps
    const { extension, upload } = clipboard(given)
    const view = new EditorView({
      state: EditorState.create({
        doc: 'One\n\nTwo',
        extensions: [buffer, markdownSupport, extension, workspace.of({ props: given } as Workspace)],
      }),
    })
    document.body.append(view.dom)
    const done = upload(view, [new File([''], 'a.png')], { from: 3, to: 3 })
    view.destroy()
    store('![a](a.png)')
    await done
    return onError
  }

  it('get their place in it, as it is by then', async () => {
    let text = 'New\n\nOne\n\nTwo!'
    const onError = await leave(async (id, change) => {
      expect(id).toBe('note')
      text = change(text)
      return undefined as never
    })
    expect(text).toBe('New\n\nOne\n![a](a.png)\n\nTwo!')
    expect(onError).not.toHaveBeenCalled()
  })

  it('are named when that is not possible', async () => {
    const onError = await leave(() => Promise.reject(new Error('This note is in the trash.')))
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      'Could not put a.png into the note. This note is in the trash.',
    )
  })
})

describe('a clipboard with a file', () => {
  const picture = new File(['png'], 'image.png', { type: 'image/png' })
  function paste(types: Record<string, string>, files: File[], doc = '', caret = 0) {
    const onFiles = vi.fn(async () => '![image](assets/image.png)')
    const props = { onFiles, onError: vi.fn() } as unknown as EditorProps
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: { anchor: caret },
        extensions: [markdownSupport, clipboard(() => props).extension],
      }),
    })
    onTestFinished(() => view.destroy())
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', {
      value: { files, getData: (type: string) => types[type] ?? '' },
    })
    view.contentDOM.dispatchEvent(event)
    return { text: () => view.state.doc.toString(), onFiles }
  }
  const cells = '<table><tr><td>name</td><td>price</td></tr><tr><td>Tea</td><td>2.5</td></tr></table>'

  it('pastes the cells of a spreadsheet, which copies a picture of them too', () => {
    const { text, onFiles } = paste({ 'text/html': cells, 'text/plain': 'name\tprice\nTea\t2.5' }, [picture])
    expect(text()).toBe('| name | price |\n| --- | --- |\n| Tea | 2.5 |')
    expect(onFiles).not.toHaveBeenCalled()
  })
  it('pastes the text of a document that comes with a picture of it', () => {
    const { text, onFiles } = paste({ 'text/html': '<style>p {}</style><p>Some <b>words</b></p>' }, [picture])
    expect(text()).toBe('Some **words**')
    expect(onFiles).not.toHaveBeenCalled()
  })
  it('keeps the look of a long document', () => {
    const html = `<p style="${'color:#000000;'.repeat(50_000)}">Some <b>words</b></p>`
    const { text } = paste({ 'text/html': html, 'text/plain': 'Some words' }, [])
    expect(text()).toBe('Some **words**')
  })
  it('pastes such cells as they are into code', () => {
    const types = { 'text/html': cells, 'text/plain': 'name\tprice' }
    const { text, onFiles } = paste(types, [picture], '```\n\n```', 4)
    expect(text()).toBe('```\nname\tprice\n```')
    expect(onFiles).not.toHaveBeenCalled()
  })
  it('uploads a picture that was copied from a page, which says nothing but where it is', async () => {
    const html = '<meta charset="utf-8"><style>img {}</style><img src="https://example.org/image.png" alt="">'
    const { text, onFiles } = paste({ 'text/html': html }, [picture])
    expect(onFiles).toHaveBeenCalledWith([picture])
    await vi.waitFor(() => expect(text()).toBe('![image](assets/image.png)'))
  })
  it('uploads a file that was copied with its name', () => {
    const file = new File(['pdf'], 'paper.pdf', { type: 'application/pdf' })
    const { onFiles } = paste({ 'text/plain': 'paper.pdf' }, [file])
    expect(onFiles).toHaveBeenCalledWith([file])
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
