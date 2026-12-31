// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { render, type } from '../../ui/testing'
import { Items } from './ViewMenu'

it('finds a value with an accent, however the file that has it stores the accent', () => {
  // A Mac can store "ü" as a "u" with a separate mark.
  const munich = 'München'.normalize('NFD')
  const pick = vi.fn()
  const { host } = render(
    <Items
      label="City"
      items={[munich, 'Rome'].map((value) => ({ value, label: value }))}
      onPick={pick}
      typed={String}
    />,
  )
  const field = host.querySelector('input')!
  const found = () => [...host.querySelectorAll('.view-item')].map((item) => item.textContent)
  type(field, 'mün')
  expect(found()).toEqual([munich, '“mün”'])
  // It is that value, and not another one that looks the same.
  type(field, 'münchen')
  expect(found()).toEqual([munich])
  act(() => void field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(pick.mock.calls).toEqual([[munich]])
})
