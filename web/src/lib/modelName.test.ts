import { expect, it } from 'vitest'
import { formatModelLabel, providerNameOf, shortModelName, splitModelRef } from './modelName'

it('splits qualified model IDs without breaking colons inside model names', () => {
  expect(splitModelRef('llama3.2:latest')).toEqual({ providerId: '', model: 'llama3.2:latest' })
  expect(splitModelRef('p_123::gemini-2.5-flash')).toEqual({
    providerId: 'p_123',
    model: 'gemini-2.5-flash',
  })
  expect(splitModelRef('env_openrouter::deepseek/deepseek-r1:free')).toEqual({
    providerId: 'env_openrouter',
    model: 'deepseek/deepseek-r1:free',
  })
})

it('formats display labels using provider names when multiple providers exist', () => {
  const providers = [
    { id: '', name: 'openrouter' },
    { id: 'p_abc', name: 'aistudio' },
  ]
  expect(providerNameOf('p_abc', providers)).toBe('aistudio')
  expect(formatModelLabel('anthropic/claude-sonnet', [providers[0]])).toBe('anthropic/claude-sonnet')
  expect(formatModelLabel('anthropic/claude-sonnet', providers)).toBe('openrouter · anthropic/claude-sonnet')
  expect(formatModelLabel('p_abc::gemini-2.5-flash', providers)).toBe('aistudio · gemini-2.5-flash')
  expect(shortModelName('p_abc::google/gemini-2.5-flash')).toBe('gemini-2.5-flash')
})
