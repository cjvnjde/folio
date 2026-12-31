import { expect, it } from 'vitest'
import { modelSettings } from './models'
import { workspace } from '../testing'

it('honors valid overrides and drops the effort of a disabled model, even if valid for the default', () => {
  const { options } = workspace()
  const settings = (model: string, reasoningEffort: string) =>
    modelSettings(options, { text: '', model, reasoningEffort })
  expect(settings('other', 'high')).toEqual({ model: 'other', reasoningEffort: 'high' })
  expect(settings('removed', 'low')).toEqual({ model: undefined, reasoningEffort: undefined })
  expect(settings('fast', 'high')).toEqual({ model: 'fast', reasoningEffort: undefined })
})
