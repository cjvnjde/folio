import { parseSkinTone } from '../icons/emojiState'
import { demo } from '../lib/demo'
import type { SettingsValues } from '../settings/Settings'
import { parseShortcuts } from '../ui/commands'
import type { RightPanel } from './panels'

/** How the owner left the workspace. The settings are a part of it. */
export interface Preferences extends SettingsValues {
  source: boolean
  // The file tree: whether it is open, and how wide it is.
  left: boolean
  width: number
  chatWidth?: number
  // Of the chat over the note.
  chatHeight?: number
  outlineWidth?: number
  reviewWidth?: number
  chatMinimized: boolean
  side: RightPanel | null
  outline: boolean
}

export const defaultTreeWidth = 264

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const oneOf = <T extends string>(value: unknown, options: readonly T[]) =>
  options.find((option) => option === value)

/** Reads stored preferences. Anything missing or damaged gets its default. */
export function parsePreferences(stored: unknown, aiConfigured: boolean): Preferences {
  const given = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>
  const fontSize = number(given.fontSize) ?? 0
  const ai = given.ai as { enabled?: unknown } | null | undefined
  return {
    left: given.left !== false,
    width: number(given.width) ?? defaultTreeWidth,
    source: given.source === true,
    // Without a choice in the app, the server's counts.
    theme: oneOf(given.theme, ['light', 'dark', 'system']),
    fontSize: Number.isInteger(fontSize) && fontSize >= 12 && fontSize <= 24 ? fontSize : 0,
    contentWidth: oneOf(given.contentWidth, ['narrow', 'medium', 'wide']) ?? 'narrow',
    skinTone: parseSkinTone(given.skinTone),
    // A visit starts with the note alone.
    side: null,
    outline: given.outline === true,
    chatMinimized: typeof given.chatMinimized === 'boolean' ? given.chatMinimized : !aiConfigured,
    chatWidth: number(given.chatWidth),
    chatHeight: number(given.chatHeight),
    outlineWidth: number(given.outlineWidth),
    reviewWidth: number(given.reviewWidth),
    revealMarkup: given.revealMarkup === true,
    invisibles: given.invisibles === true,
    spelling: given.spelling !== false,
    spellingLanguages: Array.isArray(given.spellingLanguages)
      ? given.spellingLanguages.filter((value) => typeof value === 'string')
      : undefined,
    shortcuts: parseShortcuts(given.shortcuts),
    ai: { enabled: !demo && ai?.enabled !== false },
  }
}

// What the settings dialog changes. It is the same in all tabs, unlike the panels.
const settings: Record<keyof SettingsValues, true> = {
  theme: true,
  fontSize: true,
  contentWidth: true,
  skinTone: true,
  revealMarkup: true,
  invisibles: true,
  spelling: true,
  spellingLanguages: true,
  shortcuts: true,
  ai: true,
}
export const isSetting = (name: keyof Preferences) => name in settings

/** The names of all that is kept. */
export const preferences = Object.keys(parsePreferences(null, false)).filter(
  (name) => name !== 'side',
) as Exclude<keyof Preferences, 'side'>[]

/** The preferences after a change. Without AI, its panels close. */
export function change(prefs: Preferences, changes: Partial<Preferences>): Preferences {
  const next = { ...prefs, ...changes }
  const noPanel = !next.ai.enabled && (next.side === 'Chat' || next.side === 'Comments')
  return noPanel ? { ...next, side: null } : next
}
