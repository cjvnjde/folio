// @vitest-environment jsdom
import { expect, it } from 'vitest'
import type { ChatMessage } from '../api'
import { Messages } from './feedback'
import { file, note, workspace } from './testing'
import { render } from './testingDom'

async function show(author: 'user' | 'ai', text: string) {
  const doc = note('hello')
  const message: ChatMessage = { id: author, author, text, at: '' }
  const { options } = workspace(doc, [doc, file('Plan.md', { id: 'plan' })])
  const { host } = await render(<Messages chat doc={doc} options={options} items={[message]} />)
  return host
}
const addresses = (host: HTMLElement) =>
  [...host.querySelectorAll('a')].map((link) => link.getAttribute('href'))

it.each(['user', 'ai'] as const)('opens the heading a link of the %s points at', async (author) => {
  const host = await show(
    author,
    '[Goals](Plan.md#goals), [plan](Plan.md), [below](#risks), [gone](Gone.md#a)',
  )
  expect(addresses(host)).toEqual(['/n/plan#goals', '/n/plan', '/n/page#risks', null])
})

it('never runs or loads what an answer brings along', async () => {
  const host = await show(
    'ai',
    [
      '<img src=x onerror=alert(1)> <a href="javascript:alert(1)">x</a> [y](javascript:alert(1))',
      '![z](javascript:alert(1)) ![local](/api/files/secret)',
      '<script>alert(1)</script>',
    ].join('\n\n'),
  )
  expect(host.querySelector('iframe, script, [onerror], [src]')).toBeNull()
  expect(addresses(host).filter(Boolean)).toEqual([])
})
