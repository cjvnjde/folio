import { recordingType } from '../../voice/recorder'
import type { AssistantProps } from './types'
import type { PromptDraft } from '../message/drafts'

/** Why nothing can be sent to the assistant now. Empty when it can. */
export function unavailable({ preferences, session, vault }: AssistantProps) {
  if (!preferences.enabled) return 'AI is turned off.'
  if (vault.expired) return 'Sign in to send to AI.'
  if (!vault.online) return 'Offline. Reconnect to send.'
  if (!session.ai.configured) return 'AI is not configured.'
  if (!session.ai.model) return 'Enable a chat model in Settings.'
  return ''
}

/** Whether the fields of the assistant can be filled by talking. */
export const dictates = ({ preferences, session: { ai } }: AssistantProps) =>
  preferences.enabled && ai.configured && !!ai.voiceModel && recordingType() !== undefined

/**
 * What a prompt chose that differs from the workspace's defaults. Stored
 * choices can outlive the models and levels enabled in Settings.
 */
export function modelSettings({ session: { ai } }: AssistantProps, prompt: PromptDraft) {
  const allowed = !!prompt.model && Object.hasOwn(ai.models, prompt.model)
  const model = allowed ? prompt.model! : ai.model
  const levels = ai.models[model]
  const effort = !prompt.model || allowed ? prompt.reasoningEffort : undefined
  return {
    model: model !== ai.model ? model : undefined,
    reasoningEffort: effort && levels?.includes(effort) ? effort : undefined,
  }
}

/** The model and thinking level a prompt is sent with, and the levels it can choose from. */
export function modelInUse(options: AssistantProps, prompt: PromptDraft) {
  const { ai } = options.session
  const { model = ai.model, reasoningEffort: chosenEffort } = modelSettings(options, prompt)
  const defaultEffort = model === ai.model ? ai.defaultEffort : ai.efforts?.[model]
  return {
    model,
    levels: ai.models[model] ?? [],
    effort: chosenEffort ?? defaultEffort,
    chosenEffort,
    defaultEffort,
  }
}
