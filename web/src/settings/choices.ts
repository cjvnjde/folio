import type { SearchBackendKind, SearchSettingsView } from '../api'
import type { Session } from '../session/session'
import type { SettingsValues } from './Settings'

// What choices are called that more than one page of the settings or their search shows.

export const themes: { value: Session['theme']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

export const widths: { value: SettingsValues['contentWidth']; label: string }[] = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'medium', label: 'Medium' },
  { value: 'wide', label: 'Wide' },
]

/** Where the web can be searched. `short` is for a status, which has little room. */
export const webSearches: { value: SearchBackendKind; label: string; short?: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'auto', label: 'Auto (AI provider)', short: 'Auto' },
  { value: 'brave', label: 'Brave Search', short: 'Brave' },
  { value: 'searxng', label: 'SearXNG' },
  { value: 'tavily', label: 'Tavily' },
  { value: 'exa', label: 'Exa' },
  { value: 'openrouter', label: 'OpenRouter' },
]

/** The web search in use. The server can have its own, or none at all. */
export function webSearchState({ webKillSwitch, webEnvLabel, webBackend }: SearchSettingsView) {
  if (webKillSwitch) return 'Off'
  const chosen = webSearches.find(({ value }) => value === webBackend)
  return webEnvLabel || chosen?.short || chosen?.label || webBackend
}

/** How much the assistant remembers. */
export function memoryState(remember: boolean, count: number) {
  if (!remember) return 'Off'
  return count ? `${count} ${count === 1 ? 'thing' : 'things'}` : 'Nothing yet'
}
