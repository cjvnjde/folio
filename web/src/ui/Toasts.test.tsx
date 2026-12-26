// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from './testing'
import { notify, Toasts } from './Toasts'

HTMLElement.prototype.showPopover = () => {}

it('closes its own message only', async () => {
  render(<Toasts />)
  const shown = () => [...document.querySelectorAll('.toast > span')].map((one) => one.textContent)
  const tell = async (title: string) => {
    let close!: () => void
    await act(async () => void (close = notify(title, vi.fn())))
    return () => act(async () => close())
  }
  const first = await tell('Moved “Oslo”')
  expect(shown()).toEqual(['Moved “Oslo”'])
  const second = await tell('Moved “Rome”')
  await first()
  expect(shown()).toEqual(['Moved “Rome”'])
  await second()
  expect(shown()).toEqual([])
})
