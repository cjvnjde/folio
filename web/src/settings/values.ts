import { type SkinTone } from '../icons/emojiState'
import type { Shortcuts } from '../ui/commands'
import type { Session } from '../session/session'
import type { AIPreferences } from '../assistant/state/types'

export interface SettingsValues {
  theme?: Session['theme']
  fontSize: number
  contentWidth: 'narrow' | 'medium' | 'wide'
  skinTone: SkinTone
  revealMarkup: boolean
  invisibles: boolean
  spelling: boolean
  // The languages to check, also IDs of dictionaries. Without a choice, the ones of the browser.
  spellingLanguages?: string[]
  shortcuts: Shortcuts
  ai: AIPreferences
}

/** Changes what the app remembers for all devices. */
export interface Own {
  values: SettingsValues
  update: (change: Partial<SettingsValues>) => void
}
