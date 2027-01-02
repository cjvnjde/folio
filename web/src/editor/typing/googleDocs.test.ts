// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { asMarkdown } from './clipboard'

// What Google Docs puts on the clipboard. Every piece of text says all of its styles.
const plain = {
  'font-size': '11pt',
  'font-family': 'Arial,sans-serif',
  color: '#000000',
  'background-color': 'transparent',
  'font-weight': '400',
  'font-style': 'normal',
  'font-variant': 'normal',
  'text-decoration': 'none',
  'vertical-align': 'baseline',
}
const span = (text: string, style: Partial<typeof plain> = {}) => {
  const all = Object.entries({ ...plain, ...style }).map(([name, value]) => `${name}:${value};`)
  return `<span style="${all.join('')}white-space:pre;white-space:pre-wrap;">${text}</span>`
}
const bold = { 'font-weight': '700' }
const italic = { 'font-style': 'italic' }
const mono = { 'font-family': "'Roboto Mono',monospace" }
const struck = { 'text-decoration': 'line-through' }
const lineBreak = (style = {}) => span('<br />', style)
const link = (address: string, text: string) =>
  `<a href="${address}" style="text-decoration:none;">${span(text, { color: '#1155cc', 'text-decoration': 'underline' })}</a>`
const block = (tag: string, ...content: string[]) =>
  `<${tag} dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">${content.join('')}</${tag}>`
const p = (...content: string[]) => block('p', ...content)
const li = (level: number, content: string, style = '') =>
  `<li dir="ltr" style="list-style-type:disc;font-weight:400;${style}" aria-level="${level}">` +
  `<p dir="ltr" style="line-height:1.38;" role="presentation">${content}</p></li>`
const task = (checked: boolean, content: string) =>
  `<li dir="ltr" role="checkbox" aria-checked="${checked}" style="list-style-type:none;" aria-level="1">` +
  `<img src="data:image/png;base64,iVBORw0KGgo=" width="17.6px" height="17.6px" alt="${checked ? '' : 'un'}checked" ` +
  `aria-roledescription="checkbox" style="margin-right:3px;" />` +
  `<p dir="ltr" style="line-height:1.38;display:inline-block;" role="presentation">${content}</p></li>`
const list = (tag: 'ul' | 'ol', ...items: string[]) =>
  `<${tag} style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${items.join('')}</${tag}>`
const cell = (content: string, attributes = '') =>
  `<td ${attributes} style="border-left:solid #000000 1pt;vertical-align:top;padding:5pt;">${content}</td>`
const table = (...rows: string[][]) =>
  `<div dir="ltr" style="margin-left:0pt;" align="left"><table style="border:none;border-collapse:collapse;">` +
  `<colgroup><col width="200" /></colgroup><tbody>` +
  `${rows.map((cells) => `<tr style="height:0pt">${cells.join('')}</tr>`).join('')}</tbody></table></div>`

const pasted = (...content: string[]) =>
  asMarkdown(
    `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1a2b">` +
      `${content.join('')}</b><br class="Apple-interchange-newline">`,
  )

describe('text from Google Docs', () => {
  it('keeps what is marked with styles', () => {
    expect(
      pasted(
        p(
          span('A '),
          span('bold', bold),
          span(', '),
          span('slanted', italic),
          span(', '),
          span('gone', struck),
          span(', '),
          span('lined', { 'text-decoration': 'underline' }),
          span(' and '),
          span('marked', { 'background-color': '#ffff00' }),
          span(' word, 10'),
          `${span(`<span style="font-size:0.6em;vertical-align:super;">-5</span>`)}`,
        ),
      ),
    ).toBe('A **bold**, *slanted*, ~~gone~~, <u>lined</u> and ==marked== word, 10<sup>-5</sup>')
  })
  it('has one pair of marks around all that they cover, also where styles overlap', () => {
    const both = { ...bold, ...italic }
    expect(pasted(p(span('is bold ', bold), span('and slanted', both), span(' or slanted', italic)))).toBe(
      '**is bold *and slanted*** *or slanted*',
    )
    expect(pasted(p(span('a', italic), span('b', both), span('c', italic)))).toBe('*a**b**c*')
    expect(pasted(p(span('one ', bold), span('two', { ...bold, color: '#ff0000' })))).toBe('**one two**')
    // A mark can't begin or end at a space or a line break.
    expect(pasted(p(span('a'), span(' b ', bold), span('c'), lineBreak(bold), span('d', bold)))).toBe(
      'a **b** c  \n**d**',
    )
  })
  it('takes no white or gray background for a highlight', () => {
    const on = (color: string) => pasted(p(span('text', { 'background-color': color })))
    expect(['#ffffff', '#f8f9fa', '#1e1e1e'].map(on)).toEqual(['text', 'text', 'text'])
    expect(['#fff2cc', '#d9ead3'].map(on)).toEqual(['==text==', '==text=='])
  })
  it('has headings that are not bold as well, unless only a word is', () => {
    const large = { 'font-size': '20pt' }
    expect(pasted(block('h1', span('Plain', large)))).toBe('# Plain')
    expect(
      pasted(block('h2', span('All ', { ...large, ...bold }), span('bold', { ...large, ...bold }))),
    ).toBe('## All bold')
    expect(pasted(block('h6', span('Slanted', italic)))).toBe('###### Slanted')
    expect(pasted(block('h2', span('One '), span('word', bold)))).toBe('## One **word**')
    expect(pasted(block('h2', span('Two'), lineBreak(), span('lines')))).toBe('## Two lines')
  })
  it('has no traces of empty lines, breaks at an end and wide spaces', () => {
    expect(pasted(p(span('One')), '<br />', '<br />', p(span('Two'), lineBreak()), '<br />')).toBe(
      'One\n\nTwo',
    )
    expect(pasted(p(span('a &nbsp;b')), p(span('one'), lineBreak(), span('two')))).toBe('a b\n\none  \ntwo')
    expect(pasted(p(span('one'), lineBreak(), lineBreak(), span('two')))).toBe('one\n\ntwo')
    // Google starts a new piece wherever the look changes.
    expect(pasted(p(span('a '), span('- b', { color: '#ff0000' })))).toBe('a - b')
  })
  it('is a part of a line when a part was copied', () => {
    expect(pasted(span('some '), span('words', bold))).toBe('some **words**')
    expect(pasted(span('npm install', mono))).toBe('`npm install`')
  })
  it('keeps links, without the detour over Google', () => {
    const detour =
      'https://www.google.com/url?q=https://example.org/a_b?c%3D1&amp;sa=D&amp;source=editors&amp;usg=x'
    expect(pasted(p(span('See '), link(detour, 'this'), span('.')))).toBe(
      'See [this](https://example.org/a_b?c=1).',
    )
    expect(pasted(p(link('https://example.org', 'here'), lineBreak(), span('next')))).toBe(
      '[here](https://example.org)  \nnext',
    )
    expect(asMarkdown('<a href="https://www.google.com/url?q=javascript:a()">x</a>')).toBe(
      '[x](https://www.google.com/url?q=javascript:a\\(\\))',
    )
  })
  it('keeps pictures and lines across the page', () => {
    const picture =
      '<span style="border:none;"><img src="https://lh7-rt.googleusercontent.com/docsz/a?key=b" width="9" /></span>'
    expect(pasted(p(span(picture)), '<hr />', p(span('After')))).toBe(
      '![](https://lh7-rt.googleusercontent.com/docsz/a?key=b)\n\n* * *\n\nAfter',
    )
  })
})

describe('code from Google Docs', () => {
  it('is code in a line when it is a part of one', () => {
    expect(
      pasted(
        p(span('Run '), span('npm ', mono), span('i_t', { ...mono, ...italic, color: '#188038' }), span('!')),
      ),
    ).toBe('Run `npm i_t`!')
    expect(pasted(list('ul', li(1, span('a_b', mono) + lineBreak(mono) + span('c', mono))))).toBe(
      '- `a_b`  \n  `c`',
    )
    expect(pasted(p(span('the '), span('fn', { ...mono, ...bold })))).toBe('the **`fn`**')
  })
  it('is a block when all of its lines are code', () => {
    const code = [
      p(span('if', { ...mono, color: '#1967d2' }), span(' (a_b) {', mono)),
      p(span('&nbsp;&nbsp;', mono), span('run()', mono), lineBreak(mono), span('}', mono)),
      '<br />',
      p(span('end', mono)),
    ]
    const block = '```\nif (a_b) {\n  run()\n}\n\nend\n```'
    expect(pasted(p(span('Before')), '<br />', ...code, '<br />', p(span('After')))).toBe(
      `Before\n\n${block}\n\nAfter`,
    )
    expect(pasted(table([cell(code.join(''))]))).toBe(block)
  })
  it('is no block with a link in it, which would be lost', () => {
    const address = `<a href="https://example.org">${span('b', mono)}</a>`
    expect(pasted(p(span('a ', mono), address))).toBe('`a` [`b`](https://example.org)')
  })
})

describe('lists from Google Docs', () => {
  it('are nested, without empty lines, and count on', () => {
    // Nested lists stand beside the item that they belong to.
    const nested = list('ol', li(2, span('b')), list('ul', li(3, span('c'))))
    expect(pasted(list('ol', li(1, span('a')), nested, li(1, span('d'))))).toBe(
      '1. a\n   1. b\n      - c\n2. d',
    )
    expect(pasted(p(span('Before')), list('ul', li(1, span('a'))), p(span('After')))).toBe(
      'Before\n\n- a\n\nAfter',
    )
  })
  it('can start in a nested list', () => {
    expect(pasted(list('ul', list('ul', li(2, span('b'))), li(1, span('c'))))).toBe('- b\n- c')
    expect(pasted(list('ul', list('ol', li(2, span('b'))), li(1, span('c'))))).toBe('1. b\n\n- c')
    expect(pasted(list('ul', li(1, span('a')), list('ul', list('ul', li(3, span('c'))))))).toBe('- a\n  - c')
  })
  it('are bold only where the words are, not where the number is', () => {
    const items = [li(1, span('a', bold), 'font-weight:700;'), li(1, span('b'), 'font-weight:700;')]
    expect(pasted(list('ul', ...items))).toBe('- **a**\n- b')
  })
  it('keep their boxes, and what is done is not crossed out twice', () => {
    const items = [
      task(true, span('done ', struck) + span('it', { ...struck, ...bold })),
      task(false, span('a ') + span('b', struck)),
    ]
    expect(pasted(list('ul', ...items, list('ul', task(false, span('c')))))).toBe(
      '- [x] done **it**\n- [ ] a ~~b~~\n  - [ ] c',
    )
  })
})

describe('tables from Google Docs', () => {
  it('keep what is in a cell, and need no bold header', () => {
    const rows = [
      [cell(p(span('name', bold))), cell(p(span('an '), span('example', bold)))],
      [cell(p(span('a', bold)) + p(span('b'))), cell('<br />')],
    ]
    expect(pasted(table(...rows))).toBe('| name | an **example** |\n| --- | --- |\n| **a**<br>b |  |')
  })
  it('keep the side that a whole column is on', () => {
    const on = (side: string, text: string) =>
      cell(`<p dir="ltr" style="line-height:1.2;text-align: ${side};">${span(text)}</p>`)
    const rows = [
      [cell(p(span('a'))), on('right', 'b'), on('center', 'c')],
      [on('right', '1'), on('right', '2'), on('center', '3')],
    ]
    expect(pasted(table(...rows))).toBe('| a | b | c |\n| --- | ---: | :---: |\n| 1 | 2 | 3 |')
  })
  it('keep each cell in its column when others are merged', () => {
    const rows = [
      [cell(p(span('a')), 'colspan="2"'), cell(p(span('b')), 'rowspan="2"')],
      [cell(p(span('c'))), cell(p(span('d')))],
      [cell(p(span('all')), 'colspan="99"')],
    ]
    expect(pasted(table(...rows))).toBe('| a |  | b |\n| --- | --- | --- |\n| c | d |  |\n| all |  |  |')
  })
})

describe('styles from other pages', () => {
  it('are only how the page looks', () => {
    const html =
      `<meta charset='utf-8'><p style="font-weight: 700; font-family: monospace; background-color: rgb(13, 17, 23);">` +
      `<span style="font-style: italic; text-decoration: underline;">Dark page</span></p>`
    expect(asMarkdown(html)).toBe('Dark page')
  })
  it('keeps centered and right-aligned paragraphs and headings from Google Docs', () => {
    const centered = `<h2 dir="ltr" style="text-align: center;">${span('Title')}</h2>`
    const right = `<p dir="ltr" style="text-align: right;">${span('Signed')}</p>`
    expect(pasted(centered, right)).toBe(
      '<div align="center">\n\n## Title\n\n</div>\n\n<div align="right">\n\nSigned\n\n</div>',
    )
  })
})
