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
