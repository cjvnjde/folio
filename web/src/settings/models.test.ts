import { describe, expect, it } from 'vitest'
import type { AIConfig, AvailableModel, ModelSettings } from '../api'
import {
  available,
  chat,
  choicesOf,
  decisions,
  effortOf,
  levelsOf,
  lists,
  matching,
  pictures,
  same,
  setEffort,
  setLevels,
  setPrice,
  voice,
} from './models'

const model = (id: string, fields: Partial<AvailableModel> = {}): AvailableModel => ({
  id,
  chat: true,
  image: true,
  voice: true,
  ...fields,
})
const nobody = { model: '', effort: '' }
const saved: ModelSettings = {
  model: 'a',
  defaultEffort: 'low',
  efforts: { b: 'high' },
  models: { a: ['low', 'high'], b: ['high'] },
  imageModel: 'c',
  imageModels: ['c'],
  voiceModel: 'b',
  wordsModel: 'b',
  decisionModel: '',
  prices: {},
  advanced: { model: 'a', effort: 'high' },
  cheap: { model: 'b', effort: '' },
}
const none: ModelSettings = {
  model: '',
  defaultEffort: '',
  efforts: {},
  models: {},
  imageModel: '',
  imageModels: [],
  voiceModel: '',
  wordsModel: '',
  decisionModel: '',
  prices: {},
  advanced: nobody,
  cheap: nobody,
}

it('takes only the choices out of what the session knows, and says when they are the same', () => {
  const { efforts: _, advanced: __, cheap: ___, prices: ____, ...older } = none
  const config: AIConfig = { ...older, configured: true, endpoint: 'example.org', servers: [] }
  expect(choicesOf(config)).toEqual(none)
  const moved = { ...saved, models: { b: ['high'], a: ['high', 'low'] } }
  expect(same(saved, moved)).toBe(true)
  expect(same(saved, { ...moved, defaultEffort: 'high' })).toBe(false)
})

it('notices a list of models that is older than the choices', () => {
  expect(lists([model('a'), model('b'), model('c'), model('d')], saved)).toBe(true)
  expect(lists([model('a'), model('c')], saved)).toBe(false)
  expect(lists([model('a'), model('b')], saved)).toBe(false)
  expect(lists([model('a')], { ...none, voiceModel: 'b' })).toBe(false)
})

it('finds models by any part of their name', () => {
  const all = ['openai/gpt-6-luna', 'openai/gpt-6', 'google/gemini-3-pro'].map((id) => model(id))
  const found = (typed: string) => matching(all, typed).map(({ id }) => id)
  expect(found(' ')).toHaveLength(3)
  expect(found('Luna GPT')).toEqual(['openai/gpt-6-luna'])
  expect(found('gemini 6')).toEqual([])
})

it('puts the model with exactly the typed name first', () => {
  const all = ['openai/gpt-6-luna-pro', 'openai/gpt-6-luna', 'other/gpt-6-luna'].map((id) => model(id))
  const found = (typed: string) => matching(all, typed).map(({ id }) => id)
  const byName = ['openai/gpt-6-luna', 'other/gpt-6-luna', 'openai/gpt-6-luna-pro']
  expect(found(' GPT-6-luna')).toEqual(byName)
  expect(found('openai/gpt-6-luna')).toEqual(['openai/gpt-6-luna', 'openai/gpt-6-luna-pro'])
  // Nothing moves for only a part of a name.
  expect(found('luna')).toEqual(all.map(({ id }) => id))
})

describe('What the provider no longer has', () => {
  it('leaves everything as it is when nothing is gone', () => {
    // Without levels, the provider says nothing about them.
    expect(available([model('a'), model('b'), model('c')], saved)).toBe(saved)
  })

  it('leaves out models, uses and levels, and what depended on them', () => {
    const models = [
      model('a', { levels: ['high'] }),
      model('b', { chat: false, voice: false }),
      model('c', { image: false }),
    ]
    const advanced = { model: 'a', effort: 'high' }
    expect(available(models, saved)).toEqual({ ...none, model: 'a', models: { a: ['high'] }, advanced })
    expect(available([model('b'), model('c')], saved)).toMatchObject({
      models: { b: ['high'] },
      model: 'b',
      defaultEffort: 'high',
      advanced: nobody,
    })
  })
})

describe('Turning models on and off', () => {
  it('has a default as long as there is a chat model', () => {
    const one = chat.add(none, model('b', { levels: ['low'] }))
    expect(one).toMatchObject({ models: { b: ['low'] }, model: 'b' })
    const two = chat.add(one, model('a'))
    expect(two).toMatchObject({ models: { a: [], b: ['low'] }, model: 'b' })
    expect(chat.remove(two, 'a')).toEqual(one)
    expect(chat.remove(two, 'b').model).toBe('a')
    expect(chat.remove(one, 'b')).toEqual(none)
  })

  it('does the same for pictures', () => {
    const two = pictures.add(pictures.add(none, model('b')), model('a'))
    expect(two).toMatchObject({ imageModels: ['b', 'a'], imageModel: 'b' })
    expect(pictures.remove(two, 'b')).toMatchObject({ imageModels: ['a'], imageModel: 'a' })
    expect(pictures.standard!.set(two, 'a').imageModel).toBe('a')
    expect(pictures.remove(pictures.remove(two, 'a'), 'b')).toEqual(none)
  })

  it('has one voice model or none', () => {
    const one = voice.add(none, model('a'))
    expect(voice.on(voice.add(one, model('b')))).toEqual(['b'])
    expect(voice.on(one)).toEqual(['a'])
    expect(voice.remove(one, 'a')).toEqual(none)
  })

  it('accepts native decision models and chat models for Decisions', () => {
    const native = model('gemini-decision-2', { chat: false, image: false, voice: false, decision: true })
    const chatOnly = model('chat-a', { chat: true, decision: false })
    const voiceOnly = model('whisper', { chat: false, image: false, voice: true, decision: false })
    expect(decisions.fits(native)).toBe(true)
    expect(decisions.fits(chatOnly)).toBe(true)
    expect(decisions.fits(voiceOnly)).toBe(false)
    expect(decisions.section!(native).rank).toBeLessThan(decisions.section!(chatOnly).rank)
    const one = decisions.add(none, native)
    expect(decisions.on(one)).toEqual(['gemini-decision-2'])
    expect(decisions.remove(one, 'gemini-decision-2')).toEqual(none)
  })
})

describe('Thinking levels', () => {
  it('offers the usual ones when the provider says nothing', () => {
    expect(levelsOf(undefined, ['extreme'])).toEqual(['minimal', 'low', 'medium', 'high', 'xhigh', 'extreme'])
    expect(levelsOf(model('a', { levels: [] }), [])).toEqual([])
  })

  it('stay with each model when another one becomes the default', () => {
    const other = chat.standard!.set(saved, 'b')
    expect(other).toMatchObject({ model: 'b', defaultEffort: 'high', efforts: { a: 'low' } })
    expect([effortOf(other, 'a'), effortOf(other, 'b')]).toEqual(['low', 'high'])
    expect(chat.standard!.set(other, 'a')).toEqual(saved)
  })

  it('can be chosen in the chat once a model works with them', () => {
    const more = setEffort(setEffort(saved, 'b', 'low'), 'a', '')
    expect(more).toMatchObject({ models: { b: ['low', 'high'] }, efforts: { b: 'low' }, defaultEffort: '' })
    expect(setEffort(more, 'b', '').efforts).toEqual({})
  })

  it('leave the models and roles that they are taken from', () => {
    expect(setLevels(saved, 'a', ['high'])).toMatchObject({ defaultEffort: '', advanced: { effort: 'high' } })
    expect(setLevels(saved, 'a', ['low'])).toMatchObject({
      defaultEffort: 'low',
      advanced: { model: 'a', effort: '' },
    })
    expect(setLevels(saved, 'b', []).efforts).toEqual({})
    expect(chat.remove(saved, 'b')).toMatchObject({ efforts: {}, cheap: nobody })
  })
})

it('keeps the price of a model as long as it is on', () => {
  const price = { read: 1, written: 2 }
  const priced = setPrice(setPrice(saved, 'a', price), 'b', price)
  expect(setPrice(priced, 'a').prices).toEqual({ b: price })
  expect(chat.remove(priced, 'b').prices).toEqual({ a: price })
})
