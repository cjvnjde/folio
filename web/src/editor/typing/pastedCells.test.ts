// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { pastedCells } from './pastedCells'

const data = (text: string, html = '') =>
  ({ getData: (type: string) => (type === 'text/html' ? html : text) }) as unknown as DataTransfer

const excel = `<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head><style>td {color:black}</style></head>
<body link="#0563C1"><table border=0 cellpadding=0 width=174><!--StartFragment--><col width=87 span=2>
<tr height=21><td height=21 class=xl65 width=87>Ridge
  loop</td><td align=right x:num>1,340</td></tr>
<tr height=21><td class=xl66><a href="https://example.com/a">Lake</a></td><td></td></tr>
<!--EndFragment--></table></body></html>`
const sheets = `<meta charset='utf-8'><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #ccc;}--></style>
<table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" dir="ltr"><colgroup><col width="100"/></colgroup><tbody>
<tr><td style="font-weight:bold;">a|b</td></tr><tr><td>two<br/>lines</td></tr></tbody></table>`

it('reads the cells that a spreadsheet copies, as Markdown or as text', () => {
  const text = 'Ridge loop\t1,340\r\nLake\t\r\n'
  expect(pastedCells(data(text, excel))).toEqual([
    ['Ridge loop', '1,340'],
    ['[Lake](https://example.com/a)', ''],
  ])
  expect(pastedCells(data(text, excel), true)).toEqual([
    ['Ridge loop', '1,340'],
    ['Lake', ''],
  ])
  // One column has no tab between its cells.
  expect(pastedCells(data('a|b\n"two\nlines"', sheets), true)).toEqual([['a|b'], ['two\nlines']])
  expect(pastedCells(data('a|b\n"two\nlines"', sheets))).toEqual([['a|b'], ['two<br>lines']])
})

it('reads rows with tabs of a program that copies only text', () => {
  expect(pastedCells(data('a\t"5"" pipe"\n"x\ty"\t"b\nc"\n\t3\n'))).toEqual([
    ['a', '5" pipe'],
    ['x\ty', 'b\nc'],
    ['', '3'],
  ])
  expect(pastedCells(data('"quoted" words\tb'))).toEqual([['"quoted" words', 'b']])
})

it.each([
  ['lines of text', 'one\ntwo', ''],
  ['one cell', 'one', ''],
  ['one cell with a line break', '"one\ntwo"\n', ''],
  ['one cell of a spreadsheet', 'one', '<table><tr><td>one</td></tr></table>'],
  ['code', '\tif a:\n\t\treturn', ''],
  ['lines of code', '\ta = 1\n\tb = 2', ''],
  [
    'a page with more than a table',
    'Prices\na\tb',
    '<p>Prices</p><table><tr><td>a</td><td>b</td></tr></table>',
  ],
  ['text of a page', 'a\tb', '<p>a b</p>'],
  ['nothing', '', ''],
])('leaves %s alone', (_, text, html) => {
  expect(pastedCells(data(text, html))).toBeUndefined()
})
