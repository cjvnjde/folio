import type { AvailableModel, ModelSettings } from '../api'

/** Whether a list of the provider's models has every model the owner enabled. */
export function lists(models: AvailableModel[], { models: chat, imageModels }: ModelSettings) {
  const ids = new Set(models.map((model) => model.id))
  return [...Object.keys(chat), ...imageModels].every((id) => ids.has(id))
}
