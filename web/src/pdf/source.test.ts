// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { pageName, printed } from './source'

const fence = '```'

it.each([
  ['properties', '---\nstatus: open\n---\nText\n', '\nText\n'],
  ['a comment in a line', 'Text %%not for you%% and more\n', 'Text  and more\n'],
  [
    'comments of their own',
    'One\n\n%%\nnot\nfor you\n%%\n\n<!-- nor this -->\n\nTwo\n',
    'One\n\n\n\n\n\nTwo\n',
  ],
])('leaves out %s', (_, note, expected) => {
  expect(printed(note)).toBe(expected)
})

it.each([`\`%%code%%\` stays\n`, `${fence}\n%%code%%\n<!-- too -->\n${fence}\n`, 'Plain [[link]] #tag\n'])(
  'keeps %j',
  (note) => expect(printed(note)).toBe(note),
)

it('puts footnotes at the end, in the order that the note has them', () => {
  const note = 'One[^a] and two[^b][^a].\n\n[^a]: First\n[^b]: Second *text*\n    with more\n\nLast.\n'
  const [body, notes] = printed(note).split('<footer>')
  expect(body.replace(/\n+/g, ' ').trim()).toBe('One<sup>a</sup> and two<sup>b</sup><sup>, a</sup>. Last.')
  expect(notes.replace(/\n+/g, ' ').trim()).toBe(
    '<dl> <dt>a</dt> <dd> First </dd> <dt>b</dt> <dd> Second *text* with more </dd> </dl> </footer>',
  )
})

it('says which blocks the editor draws in place of their code', () => {
  const view = `${fence}folio-view\nsource: tasks\n${fence}`
  expect(printed(`${view}\n`)).toBe('~~~drawn-view\n{"source":"source: tasks"}\n~~~\n')
})

it('gives a chart the numbers of its table', () => {
  const note = `| Month | Food |\n| --- | --- |\n| May | 3 |\n\n${fence}folio-chart\ntype: column\n${fence}\n`
  const json = /~~~drawn-chart\n(.*)\n~~~/.exec(printed(note))![1]
  expect(JSON.parse(json)).toEqual({
    source: 'type: column',
    table: { headers: ['Month', 'Food'], rows: [['May', '3']] },
  })
})

it.each([
  ['the name of the page', '<title>Loan &amp; more</title><script>1</script>', 'Loan & more'],
  ['its first heading', '<h1>Loan</h1>', 'Loan'],
  ['what it is', '<canvas></canvas>', 'Interactive page'],
])('has only a name for interactive HTML: %s', (_, html, name) => {
  expect(pageName(html)).toBe(name)
  const text = document.createElement('div')
  text.innerHTML = printed(`${fence}html-embed\n${html}\n${fence}\n`)
  expect(text.querySelector('[data-fence="pdf-name"]')!.textContent).toBe(name)
  expect(text.textContent.trim()).toBe(name)
})
