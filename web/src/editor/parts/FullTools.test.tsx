// @vitest-environment jsdom
import { expect, it, onTestFinished } from 'vitest'
import { render } from '../../ui/testing'
import { FullTools } from './FullTools'
import css from './fullView.css?raw'

it('keeps its buttons in the middle when a wider part opens below them', () => {
  const sheet = document.head.appendChild(document.createElement('style'))
  onTestFinished(() => sheet.remove())
  sheet.textContent = css
  const { host } = render(
    <FullTools label="PDF tools" leave={() => undefined} shelf={<div className="edit-shelf" />}>
      <button>Find</button>
    </FullTools>,
  )
  const { width, marginLeft, marginRight } = getComputedStyle(host.querySelector('.edit-row')!)
  expect({ width, marginLeft, marginRight }).toEqual({
    width: 'fit-content',
    marginLeft: 'auto',
    marginRight: 'auto',
  })
})
