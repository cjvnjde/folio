import { expect, it, vi } from 'vitest'
import { commandChoices, matching } from './promptChoices'
import { modelInUse } from './models'
import { workspace } from './testing'

it('offers only the commands a prompt has a use for', () => {
  const { options } = workspace()
  const { ai } = options.session
  const actions = { open: vi.fn(), upload: vi.fn(), newChat: vi.fn() }
  const labels = (model: string, room: boolean, files: boolean, configured = true) => {
    const use = modelInUse(options, { text: '', model })
    return commandChoices({ ai: { ...ai, configured }, use, room, files }, actions).map((c) => c.label)
  }
  expect(labels('server', true, true)).toEqual(['From vault', 'From device', 'Model', 'Effort', 'New chat'])
  expect(labels('fast', true, false)).toEqual(['From device', 'Model', 'New chat'])
  expect(labels('server', false, true, false)).toEqual(['New chat'])
})

it('finds a command by its name or by the start of its hint', () => {
  const choice = (label: string, hint: string) => ({ icon: vi.fn() as never, label, hint, choose() {} })
  const commands = [choice('Model', 'openai/gpt'), choice('New chat', 'Start fresh')]
  const labels = (query: string, hints?: boolean) => matching(commands, query, hints).map((c) => c.label)
  expect(labels('CHAT', true)).toEqual(['New chat'])
  expect(labels('open', true)).toEqual(['Model'])
  expect(labels('fresh', true)).toEqual([])
  expect(labels('open')).toEqual([])
})
