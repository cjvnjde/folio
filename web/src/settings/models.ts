import type { AIConfig, AvailableModel, ModelChoice, ModelPrice, ModelSettings } from '../api'
import { splitModelRef } from '../lib/modelName'
import { byName, folded } from '../lib/text'

// The owner's choice of models while it is edited in Settings. A default always belongs to a
// model that is on.

/** Something that a model can be turned on for. Each one is a group in the settings. */
export interface ModelUse {
  name: string
  /** Whether a model of the provider can do it. */
  fits: (model: AvailableModel) => boolean
  /** The models that are on for it. */
  on: (choices: ModelSettings) => string[]
  add: (choices: ModelSettings, model: AvailableModel) => ModelSettings
  remove: (choices: ModelSettings, id: string) => ModelSettings
  /** Where there can be several: the one that does it unless the owner asks for another one. */
  standard?: {
    get: (choices: ModelSettings) => string
    set: (choices: ModelSettings, id: string) => ModelSettings
  }
  /** Optional section grouping in the picker (lower rank appears first). */
  section?: (model: AvailableModel) => { label: string; rank: number }
}

export const chat: ModelUse = {
  name: 'Chat',
  fits: (model) => model.chat,
  on: ({ models }) => Object.keys(models),
  add: (choices, { id, levels = [] }) => fitting({ ...choices, models: { ...choices.models, [id]: levels } }),
  remove(choices, id) {
    const { [id]: _, ...models } = choices.models
    return fitting({ ...choices, models })
  },
  standard: { get: ({ model }) => model, set: makeDefault },
}

export const pictures: ModelUse = {
  name: 'Pictures',
  fits: (model) => model.image,
  on: ({ imageModels }) => imageModels,
  add: (choices, { id }) => ({
    ...choices,
    imageModels: [...choices.imageModels, id],
    imageModel: choices.imageModel || id,
  }),
  remove(choices, id) {
    const imageModels = choices.imageModels.filter((other) => other !== id)
    const imageModel = choices.imageModel === id ? first(imageModels) : choices.imageModel
    return { ...choices, imageModels, imageModel }
  },
  standard: {
    get: ({ imageModel }) => imageModel,
    set: (choices, imageModel) => ({ ...choices, imageModel }),
  },
}

/** Has one model or none, so another one takes its place. */
const single = (
  key: 'voiceModel' | 'wordsModel' | 'decisionModel',
): Pick<ModelUse, 'on' | 'add' | 'remove'> => ({
  on: ({ [key]: id }) => (id ? [id] : []),
  add: (choices, { id }) => ({ ...choices, [key]: id }),
  remove: (choices) => ({ ...choices, [key]: '' }),
})

export const voice: ModelUse = { name: 'Voice', fits: (model) => model.voice, ...single('voiceModel') }

/** Evaluates closed-set decisions for search reranking, claim checks, routing, and screening. */
export const decisions: ModelUse = {
  name: 'Decisions',
  fits: (model) => Boolean(model.decision || model.chat),
  section: (model) =>
    model.decision
      ? { label: 'Native decision models', rank: 0 }
      : { label: 'Emulated with a chat model', rank: 1 },
  ...single('decisionModel'),
}

/** Suggests the next words while the owner writes. */
export const words: ModelUse = {
  name: 'Suggested words',
  fits: (model) => model.chat,
  ...single('wordsModel'),
}

/** Every use. What is not in this list is never checked against the models of the provider. */
const uses = [chat, pictures, voice, decisions, words]

/** What another chat model can do for the default one. Nobody has to. */
export const roles = ['advanced', 'cheap'] as const
export type Role = (typeof roles)[number]

const nobody: ModelChoice = { model: '', effort: '' }

/** The model that stands first in the settings. */
const first = (ids: string[]) => ids.toSorted(byName).at(0) ?? ''

/** The choices in what the session knows about AI. What was never chosen is empty. */
export function choicesOf(ai: AIConfig): ModelSettings {
  return {
    model: ai.model,
    defaultEffort: ai.defaultEffort ?? '',
    efforts: ai.efforts ?? {},
    models: ai.models,
    imageModel: ai.imageModel,
    imageModels: ai.imageModels,
    voiceModel: ai.voiceModel,
    wordsModel: ai.wordsModel,
    decisionModel: ai.decisionModel ?? '',
    prices: ai.prices ?? {},
    advanced: ai.advanced ?? nobody,
    cheap: ai.cheap ?? nobody,
  }
}

/** Whether two choices are the same. The order of models and levels says nothing. */
export function same(a: ModelSettings, b: ModelSettings) {
  const [one, other] = [a, b].map((choices) =>
    JSON.stringify(choices, (_, value: unknown) => {
      if (Array.isArray(value)) return value.map(String).toSorted(byName)
      if (!value || typeof value !== 'object') return value
      return Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)))
    }),
  )
  return one === other
}

/** Whether a list of the provider's models has every model that is on. */
export function lists(models: AvailableModel[], choices: ModelSettings) {
  const ids = new Set(models.map((model) => model.id))
  return uses.every((use) => use.on(choices).every((id) => ids.has(id)))
}

/** Leaves out what reachable providers no longer have. Without such a thing, the choices are the same object. */
export function available(
  models: AvailableModel[],
  choices: ModelSettings,
  unreachable?: ReadonlySet<string>,
) {
  const offered = new Map(models.map((model) => [model.id, model]))
  const offline = (id: string) => !!unreachable?.size && unreachable.has(splitModelRef(id).providerId)
  let left = choices
  for (const use of uses)
    for (const id of use.on(choices)) {
      if (offline(id)) continue
      const model = offered.get(id)
      if (!model || !use.fits(model)) left = use.remove(left, id)
    }
  for (const [id, levels] of Object.entries(left.models)) {
    if (offline(id)) continue
    const supported = offered.get(id)?.levels
    if (supported && !levels.every((level) => supported.includes(level)))
      left = setLevels(
        left,
        id,
        levels.filter((level) => supported.includes(level)),
      )
  }
  return left
}

/** The models with every typed word in their name or provider. One with exactly this name comes first. */
export function matching(models: AvailableModel[], typed: string) {
  const name = folded(typed).trim()
  if (!name) return models
  const words = name.split(/\s+/)
  const found = models.filter(({ id, provider }) => {
    const raw = splitModelRef(id).model
    const haystack = folded(`${provider ?? ''} ${raw}`)
    return words.every((word) => haystack.includes(word))
  })
  // The provider in front of the name can be left out.
  const isExact = ({ id }: AvailableModel) => {
    const raw = splitModelRef(id).model
    return [raw, raw.slice(raw.lastIndexOf('/') + 1)].map(folded).includes(name)
  }
  return [...found.filter(isExact), ...found.filter((model) => !isExact(model))]
}

/** Takes away roles, levels and prices of models that don't have them any more. */
function fitting(settings: ModelSettings): ModelSettings {
  const { models, model, defaultEffort = '', efforts = {}, prices = {} } = settings
  const has = (id: string, effort: string) => Object.hasOwn(models, id) && models[id].includes(effort)
  const role = (choice = nobody) => {
    if (!Object.hasOwn(models, choice.model)) return nobody
    return !choice.effort || has(choice.model, choice.effort) ? choice : { ...choice, effort: '' }
  }
  const fits = {
    ...settings,
    defaultEffort: has(model, defaultEffort) ? defaultEffort : '',
    efforts: Object.fromEntries(Object.entries(efforts).filter(([id, effort]) => has(id, effort))),
    prices: Object.fromEntries(Object.entries(prices).filter(([id]) => Object.hasOwn(models, id))),
    advanced: role(settings.advanced),
    cheap: role(settings.cheap),
  }
  if (Object.hasOwn(models, model)) return fits
  // Another one takes over when the default model goes.
  return makeDefault({ ...fits, model: '' }, first(Object.keys(models)))
}

/** The thinking level that a chat model works with unless a message chooses another one. */
export const effortOf = ({ model, defaultEffort, efforts }: ModelSettings, id: string) =>
  (id === model ? defaultEffort : efforts?.[id]) ?? ''

/** Lets a chat model work with a thinking level, which is on from then. */
export function setEffort(choices: ModelSettings, id: string, effort: string): ModelSettings {
  const levels = choices.models[id]
  const next = effort && !levels.includes(effort) ? setLevels(choices, id, [...levels, effort]) : choices
  if (id === next.model) return { ...next, defaultEffort: effort }
  const { [id]: _, ...efforts } = next.efforts ?? {}
  return { ...next, efforts: effort ? { ...efforts, [id]: effort } : efforts }
}

/** Makes a chat model the default. Every model keeps its thinking level. */
function makeDefault(choices: ModelSettings, id: string): ModelSettings {
  const { model, defaultEffort, efforts } = choices
  const { [id]: _, ...others } = efforts ?? {}
  if (model && defaultEffort) others[model] = defaultEffort
  return { ...choices, model: id, defaultEffort: effortOf(choices, id), efforts: others }
}

const usual = ['minimal', 'low', 'medium', 'high', 'xhigh']

/** The thinking levels to choose from. Many providers don't say which ones a model has. */
export const levelsOf = (model: AvailableModel | undefined, enabled: string[]) =>
  model?.levels ?? [...new Set([...usual, ...enabled])]

/** Sets the thinking levels that a message can choose for a model. */
export function setLevels(choices: ModelSettings, id: string, levels: string[]): ModelSettings {
  // The usual ones stand in their order, and those with other names after them.
  const place = (level: string) => (usual.includes(level) ? usual.indexOf(level) : usual.length)
  const sorted = levels.toSorted((a, b) => place(a) - place(b))
  return fitting({ ...choices, models: { ...choices.models, [id]: sorted } })
}

/** Sets what a model costs, or without a price leaves that to the provider and the public list. */
export function setPrice(choices: ModelSettings, id: string, price?: ModelPrice): ModelSettings {
  const { [id]: _, ...prices } = choices.prices ?? {}
  return { ...choices, prices: price ? { ...prices, [id]: price } : prices }
}
