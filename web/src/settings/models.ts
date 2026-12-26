import type { AvailableModel, ModelChoice, ModelPrice, ModelSettings } from '../api'

// The owner's choice of models while it is edited in Settings. A default always
// belongs to an enabled model, and is empty until one is chosen.

/** What a chat model can be there for. Only the first one is needed. */
export const roles = ['default', 'advanced', 'cheap'] as const
export type Role = (typeof roles)[number]

const nobody: ModelChoice = { model: '', effort: '' }

/** The model of a role and its thinking level. Without one, the default model does the work. */
export function chosen(settings: ModelSettings, role: Role): ModelChoice {
  if (role !== 'default') return settings[role] ?? nobody
  return { model: settings.model, effort: settings.defaultEffort ?? '' }
}

/** Gives a role to a model. */
export function assign(settings: ModelSettings, role: Role, choice: ModelChoice): ModelSettings {
  if (role !== 'default') return { ...settings, [role]: choice }
  return { ...settings, model: choice.model, defaultEffort: choice.effort }
}

/** Takes away roles and thinking levels of models that don't have them any more. */
const fitting = (settings: ModelSettings) =>
  roles.reduce((fits, role) => {
    const { model, effort } = chosen(settings, role)
    const levels = settings.models[model]
    if ((!model && !effort) || (levels && (!effort || levels.includes(effort)))) return fits
    return assign(fits, role, levels ? { model, effort: '' } : nobody)
  }, settings)

/** Whether a list of the provider's models has every model the owner enabled. */
export function lists(models: AvailableModel[], { models: chat, imageModels, voiceModel }: ModelSettings) {
  const ids = new Set(models.map((model) => model.id))
  const voice = voiceModel ? [voiceModel] : []
  return [...Object.keys(chat), ...imageModels, ...voice].every((id) => ids.has(id))
}

/**
 * Starts editing the saved choices with what the provider offers now. Leaves
 * out what it no longer has, and says so in `stale`. Enabled models come first.
 */
export function reconcile(models: AvailableModel[], saved: ModelSettings) {
  const offered = new Map(models.map((model) => [model.id, model]))
  const chat = new Map<string, string[]>()
  let stale = false
  for (const [id, levels] of Object.entries(saved.models)) {
    const model = offered.get(id)
    const supported = model?.levels
    if (model?.chat) chat.set(id, supported ? levels.filter((l) => supported.includes(l)) : levels)
    if (chat.get(id)?.length !== levels.length) stale = true
  }
  const imageModels = saved.imageModels.filter((id) => offered.get(id)?.image)
  if (imageModels.length !== saved.imageModels.length) stale = true
  const voiceModel = offered.get(saved.voiceModel)?.voice ? saved.voiceModel : ''
  if (voiceModel !== saved.voiceModel) stale = true
  const { imageModel, prices = {} } = saved
  const choices = fitting({
    models: Object.fromEntries(chat),
    model: saved.model,
    defaultEffort: saved.defaultEffort,
    advanced: chosen(saved, 'advanced'),
    cheap: chosen(saved, 'cheap'),
    imageModels,
    imageModel: imageModels.includes(imageModel) ? imageModel : '',
    voiceModel,
    prices: Object.fromEntries(Object.entries(prices).filter(([id]) => chat.has(id))),
  })
  const enabled = (id: string) => Number(chat.has(id) || imageModels.includes(id) || id === voiceModel)
  const catalog = models.toSorted((a, b) => enabled(b.id) - enabled(a.id) || a.id.localeCompare(b.id))
  return { choices, catalog, stale }
}

/** Enables or disables a model for chat. The first one becomes the default. */
export function toggleChat(choices: ModelSettings, id: string): ModelSettings {
  const { [id]: enabled, ...others } = choices.models
  if (!enabled) {
    const { model, defaultEffort } = choices
    return {
      ...choices,
      models: { ...others, [id]: [] },
      model: model || id,
      defaultEffort: model ? defaultEffort : '',
    }
  }
  return setPrice(fitting({ ...choices, models: others }), id)
}

/** Enables or disables a model for images. The first one becomes the default. */
export function toggleImage(choices: ModelSettings, id: string): ModelSettings {
  const { imageModels, imageModel } = choices
  if (!imageModels.includes(id))
    return { ...choices, imageModels: [...imageModels, id], imageModel: imageModel || id }
  return {
    ...choices,
    imageModels: imageModels.filter((i) => i !== id),
    imageModel: imageModel === id ? '' : imageModel,
  }
}

/** Chooses the model for recordings, or none. There is nowhere to pick another, so one is enough. */
export function toggleVoice(choices: ModelSettings, id: string): ModelSettings {
  return { ...choices, voiceModel: choices.voiceModel === id ? '' : id }
}

/** Sets the thinking levels that a prompt can choose for a model. */
export function setLevels(choices: ModelSettings, id: string, levels: string[]): ModelSettings {
  return fitting({ ...choices, models: { ...choices.models, [id]: levels } })
}

/** Sets what a model costs, or without a price leaves that to the provider and the public list. */
export function setPrice(choices: ModelSettings, id: string, price?: ModelPrice): ModelSettings {
  const { [id]: _, ...prices } = choices.prices ?? {}
  return { ...choices, prices: price ? { ...prices, [id]: price } : prices }
}

/** Whether a kind of model is enabled without a default. */
export function missingDefault({ models, model, imageModels, imageModel }: ModelSettings) {
  return (Object.keys(models).length > 0 && !model) || (imageModels.length > 0 && !imageModel)
}
