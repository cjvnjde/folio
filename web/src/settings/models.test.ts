import { describe, expect, it } from 'vitest'
import type { AvailableModel, ModelSettings } from '../api'
import {
  assign,
  chosen,
  lists,
  missingDefault,
  reconcile,
  setLevels,
  setPrice,
  toggleChat,
  toggleImage,
  toggleVoice,
} from './models'

const model = (id: string, fields: Partial<AvailableModel> = {}) => ({
  id,
  chat: true,
  image: true,
  voice: true,
  ...fields,
})
const saved: ModelSettings = {
  model: 'a',
  defaultEffort: 'low',
  models: { a: ['low', 'high'], b: [] },
  imageModel: 'c',
  imageModels: ['c'],
  voiceModel: 'b',
  prices: {},
  advanced: { model: 'a', effort: 'high' },
  cheap: { model: 'b', effort: '' },
}
const none: ModelSettings = {
  model: '',
  defaultEffort: '',
  models: {},
  imageModel: '',
  imageModels: [],
  voiceModel: '',
  prices: {},
  advanced: { model: '', effort: '' },
  cheap: { model: '', effort: '' },
}

it('notices a list of models that is older than the saved choices', () => {
  expect(lists([model('a'), model('b'), model('c'), model('d')], saved)).toBe(true)
  expect(lists([model('a'), model('c')], saved)).toBe(false)
  expect(lists([model('a'), model('b')], saved)).toBe(false)
  expect(lists([model('a')], { ...none, voiceModel: 'b' })).toBe(false)
})

describe('Editing the saved choices', () => {
  it('keeps them as they are and lists the enabled models first', () => {
    const { choices, catalog, stale } = reconcile(
      ['d', '0', 'c', 'b', 'a'].map((id) => model(id)),
      saved,
    )
    expect(choices).toEqual(saved)
    expect(catalog.map((m) => m.id)).toEqual(['a', 'b', 'c', '0', 'd'])
    expect(stale).toBe(false)
  })

  it('keeps thinking levels that the provider says nothing about', () => {
    expect(reconcile([model('a'), model('b'), model('c')], saved).choices.models.a).toEqual(['low', 'high'])
  })

  it('leaves out models, kinds and levels that are gone, with their defaults', () => {
    const { choices, stale } = reconcile(
      [
        model('a', { levels: ['high'] }),
        model('b', { chat: false, voice: false }),
        model('c', { image: false }),
      ],
      saved,
    )
    expect(stale).toBe(true)
    const advanced = { model: 'a', effort: 'high' }
    expect(choices).toEqual({ ...none, model: 'a', models: { a: ['high'] }, advanced })
    expect(reconcile([model('b'), model('c')], saved)).toMatchObject({
      stale: true,
      choices: { models: { b: [] }, model: '', defaultEffort: '' },
    })
  })
})

describe('Choosing models', () => {
  it('makes the first chat model the default, and leaves none when that one is disabled', () => {
    const one = toggleChat(none, 'a')
    const two = toggleChat(one, 'b')
    expect(two).toMatchObject({ models: { a: [], b: [] }, model: 'a' })
    expect(toggleChat(two, 'b')).toEqual(one)
    const left = toggleChat(two, 'a')
    expect(left).toMatchObject({ models: { b: [] }, model: '' })
    expect(missingDefault(left)).toBe(true)
  })

  it('does the same for image models', () => {
    const two = toggleImage(toggleImage(none, 'a'), 'b')
    expect(two).toMatchObject({ imageModels: ['a', 'b'], imageModel: 'a' })
    expect(missingDefault(two)).toBe(false)
    expect(missingDefault(toggleImage(two, 'a'))).toBe(true)
  })

  it('has one voice model or none', () => {
    const one = toggleVoice(none, 'a')
    expect(one.voiceModel).toBe('a')
    expect(toggleVoice(one, 'b')).toEqual({ ...none, voiceModel: 'b' })
    expect(toggleVoice(one, 'a')).toEqual(none)
    expect(missingDefault(one)).toBe(false)
  })

  it('drops the default thinking level with the level or the model it belongs to', () => {
    expect(setLevels(saved, 'a', ['high']).defaultEffort).toBe('')
    expect(setLevels(saved, 'a', ['low']).defaultEffort).toBe('low')
    expect(setLevels(saved, 'b', ['high']).defaultEffort).toBe('low')
    expect(toggleChat(saved, 'a').defaultEffort).toBe('')
    expect(toggleChat(saved, 'b').defaultEffort).toBe('low')
  })
})

it('gives each role a model of its own, and takes it away with the model or the level', () => {
  const roles = (settings: ModelSettings) => [chosen(settings, 'advanced'), chosen(settings, 'cheap')]
  const nobody = { model: '', effort: '' }
  const a = { model: 'a', effort: 'low' }
  const both = assign(assign(saved, 'advanced', a), 'cheap', a)
  expect(roles(both)).toEqual([a, a])
  expect(roles(setLevels(both, 'a', ['high']))).toEqual([
    { model: 'a', effort: '' },
    { model: 'a', effort: '' },
  ])
  expect(roles(toggleChat(both, 'a'))).toEqual([nobody, nobody])
  expect(assign(saved, 'default', { model: 'b', effort: '' })).toMatchObject({
    model: 'b',
    defaultEffort: '',
  })
  // Settings from before there were roles.
  const { advanced: _, cheap: __, ...older } = saved
  expect(roles(older)).toEqual([nobody, nobody])
})

it('keeps the price of a model as long as it is enabled', () => {
  const price = { read: 1, written: 2 }
  const priced = setPrice(setPrice(saved, 'a', price), 'b', price)
  expect(reconcile([model('a')], priced).choices.prices).toEqual({ a: price })
  expect(setPrice(priced, 'a').prices).toEqual({ b: price })
  expect(toggleChat(priced, 'b').prices).toEqual({ a: price })
})
