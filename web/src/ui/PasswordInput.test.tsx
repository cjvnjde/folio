// @vitest-environment jsdom
import { act } from 'react'
import { expect, it } from 'vitest'
import { PasswordInput } from './PasswordInput'
import { render } from './testingDom'

it('toggles between masked password and plain text preview', async () => {
  const { host } = await render(
    <PasswordInput aria-label="Provider API key" toggleLabel="API key" defaultValue="secret-123" />,
  )
  const input = host.querySelector<HTMLInputElement>('input')!
  const button = () => host.querySelector<HTMLButtonElement>('button.password-toggle')!

  expect(input.type).toBe('password')
  expect(button().getAttribute('aria-label')).toBe('Show API key')
  expect(button().getAttribute('aria-pressed')).toBe('false')

  await act(async () => button().click())
  expect(input.type).toBe('text')
  expect(button().getAttribute('aria-label')).toBe('Hide API key')
  expect(button().getAttribute('aria-pressed')).toBe('true')

  await act(async () => button().click())
  expect(input.type).toBe('password')
  expect(button().getAttribute('aria-label')).toBe('Show API key')
  expect(button().getAttribute('aria-pressed')).toBe('false')
})

it('hides the toggle and stays masked when disabled', async () => {
  const { host, update } = await render(
    <PasswordInput aria-label="OpenAlex API key" toggleLabel="API key" defaultValue="secret" />,
  )
  await act(async () => host.querySelector<HTMLButtonElement>('button.password-toggle')!.click())
  expect(host.querySelector<HTMLInputElement>('input')!.type).toBe('text')

  await update(
    <PasswordInput aria-label="OpenAlex API key" toggleLabel="API key" defaultValue="secret" disabled />,
  )
  expect(host.querySelector<HTMLInputElement>('input')!.type).toBe('password')
  expect(host.querySelector('button.password-toggle')).toBeNull()
})
