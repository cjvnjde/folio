// @vitest-environment jsdom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { getModels, saveModels, type AIConfig } from '../api'
import { render } from '../assistant/testingDom'
import type { Session } from '../session/session'
import { ModelSettings } from './ModelSettings'

vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  getModels: vi.fn(),
  saveModels: vi.fn(async (choices: object) => ({ ...config, ...choices })),
}))

const config: AIConfig = {
  configured: true,
  endpoint: 'example.org',
  model: 'a',
  defaultEffort: '',
  models: { a: [] },
  imageModel: '',
  imageModels: [],
  voiceModel: '',
}

it('enables a model, keeps it over a refresh and saves the choice', async () => {
  const models = ['a', 'b'].map((id) => ({ id, chat: true, image: false, voice: true, levels: ['low'] }))
  vi.mocked(getModels).mockResolvedValue({ models, config })
  const onSave = vi.fn()
  const session = { trusted: false, ai: config } as Session
  const { host, button } = await render(<ModelSettings session={session} onSave={onSave} />)
  const click = (name: string) => act(async () => button(name).click())
  const box = (name: string) => host.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!
  const chat = (id: string) => box(`Chat: ${id}`)
  await click('Manage models')
  expect(chat('a').checked).toBe(true)
  await act(async () => chat('b').click())
  await act(async () => box('Voice: b').click())
  await click('Refresh models')
  expect(chat('b').checked).toBe(true)
  await click('Save models')
  expect(saveModels).toHaveBeenCalledWith(
    expect.objectContaining({ model: 'a', models: { a: [], b: [] }, voiceModel: 'b' }),
  )
  expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ models: { a: [], b: [] } }))
  expect(host.textContent).toContain('Models saved for this workspace.')
})

it('shows what a model costs, and keeps the price of the owner instead', async () => {
  const price = { read: 1, written: 5, cached: 0.1 }
  const models = [
    { id: 'a', chat: true, image: false, voice: false, levels: [], price },
    { id: 'noname', chat: true, image: false, voice: false, levels: [] },
  ]
  vi.mocked(getModels).mockResolvedValue({ models, config: { ...config, models: { a: [], noname: [] } } })
  const ai: AIConfig = { ...config, models: { a: [], noname: [] } }
  const session = { trusted: false, ai } as Session
  const { host, button } = await render(<ModelSettings session={session} onSave={vi.fn()} />)
  const field = (id: string, what: string) =>
    host.querySelector<HTMLInputElement>(`[aria-label="Price for what ${id} ${what}"]`)!
  const type = (input: HTMLInputElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  await act(async () => button('Manage models').click())
  expect(field('a', 'reads').placeholder).toBe('1')
  expect(field('noname', 'reads').placeholder).toBe('–')
  await type(field('a', 'writes'), '8')
  // Half a price is none.
  await type(field('noname', 'reads'), '2')
  await act(async () => button('Save models').click())
  expect(vi.mocked(saveModels).mock.lastCall![0].prices).toEqual({ a: { read: 1, written: 8, cached: 0.1 } })
})

it('shows the role of each model', async () => {
  const ai: AIConfig = {
    ...config,
    models: { a: [], big: ['high'], small: [] },
    advanced: { model: 'big', effort: 'high' },
    cheap: { model: 'small', effort: '' },
  }
  const models = ['a', 'big', 'small'].map((id) => ({ id, chat: true, image: false, voice: false }))
  vi.mocked(getModels).mockResolvedValue({ models, config: ai })
  const session = { trusted: false, ai } as Session
  const { host, button } = await render(<ModelSettings session={session} onSave={vi.fn()} />)
  const rows = [...host.querySelectorAll('.selected-models li')].map((row) => row.textContent)
  expect(rows).toEqual(['aChatDefault', 'bigChat· Thinking highAdvanced', 'smallChatCheap'])
  await act(async () => button('Manage models').click())
  const field = (name: string) => host.querySelector(`button[aria-label="${name}"]`)?.textContent
  expect(field('Advanced model')).toBe('big')
  expect(field('Thinking level of the advanced model')).toBe('high')
  expect(field('Cheap model')).toBe('small')
  expect(field('Thinking level of the cheap model')).toBeUndefined()
  await act(async () => button('Save models').click())
  expect(vi.mocked(saveModels).mock.lastCall![0]).toMatchObject({ advanced: ai.advanced, cheap: ai.cheap })
})
