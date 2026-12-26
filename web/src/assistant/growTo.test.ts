// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { growTo } from './growTo'

function element(html: string) {
  const host = document.createElement('div')
  host.innerHTML = html
  return host
}

it('keeps what is there while an answer grows, also inside its last block', () => {
  const host = element('')
  const steps = [
    '<p>First</p>',
    '<p>First one</p><ul><li>A</li></ul>',
    '<p>First one</p><ul><li>A <strong>bold</strong> point</li><li>B</li></ul>',
    '<p>First one</p><ul><li>A <strong>bold</strong> point</li><li>B</li></ul><table><tbody><tr><td>1</td></tr></tbody></table>',
  ]
  growTo(host, element(steps[0]))
  const text = host.querySelector('p')!.firstChild
  growTo(host, element(steps[1]))
  const point = host.querySelector('li')
  for (const step of steps.slice(2)) {
    growTo(host, element(step))
    expect(host.innerHTML).toBe(step)
  }
  expect(host.querySelector('p')!.firstChild).toBe(text)
  expect(host.querySelector('li')).toBe(point)
})

it('replaces what became something else', () => {
  const host = element('<p>Name | Price</p><p>x</p>')
  growTo(host, element('<table><tbody><tr><td>Name</td></tr></tbody></table>'))
  expect(host.innerHTML).toBe('<table><tbody><tr><td>Name</td></tr></tbody></table>')
  growTo(host, element('Short'))
  growTo(host, element('Other'))
  expect(host.innerHTML).toBe('Other')
  growTo(host, element('<ol start="2"><li>Two</li></ol>'))
  growTo(host, element('<ol><li>Two</li><li>Three</li></ol>'))
  expect(host.innerHTML).toBe('<ol><li>Two</li><li>Three</li></ol>')
})
