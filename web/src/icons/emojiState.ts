import { useEffect, useState } from 'react'
import { keepState, readState, watchState } from '../sync/appState'

export const skinTones = [
  { value: '', label: 'Default', modifier: '', sample: '✋' },
  { value: 'light', label: 'Light', modifier: '\u{1F3FB}', sample: '✋🏻' },
  { value: 'medium-light', label: 'Medium-light', modifier: '\u{1F3FC}', sample: '✋🏼' },
  { value: 'medium', label: 'Medium', modifier: '\u{1F3FD}', sample: '✋🏽' },
  { value: 'medium-dark', label: 'Medium-dark', modifier: '\u{1F3FE}', sample: '✋🏾' },
  { value: 'dark', label: 'Dark', modifier: '\u{1F3FF}', sample: '✋🏿' },
] as const

export type SkinTone = (typeof skinTones)[number]['value']
export type Toned = Exclude<SkinTone, ''>

const toneValues = new Set<string>(skinTones.map(({ value }) => value))

export const parseSkinTone = (value: unknown): SkinTone =>
  typeof value === 'string' && toneValues.has(value) ? (value as SkinTone) : ''

/** Default skin tone from Settings, synced across devices. */
export const readSkinTone = (): SkinTone => parseSkinTone(readState('prefs.skinTone'))

const RECENT_KEY = 'recentEmoji'
const MAX_RECENT = 16

export function parseRecentEmoji(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const list: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item || seen.has(item)) continue
    seen.add(item)
    list.push(item)
    if (list.length >= MAX_RECENT) break
  }
  return list
}

export const readRecentEmoji = (): string[] => parseRecentEmoji(readState(RECENT_KEY))

const listeners = new Set<() => void>()

/** Remembers an emoji that the owner picked, for all devices and tabs. */
export function rememberEmoji(emoji: string) {
  if (!emoji) return
  const next = [emoji, ...readRecentEmoji().filter((one) => one !== emoji)].slice(0, MAX_RECENT)
  keepState(RECENT_KEY, next)
  for (const update of listeners) update()
}

/** Recent emoji picks, staying in sync across tabs and devices. */
export function useRecentEmoji() {
  const [recent, setRecent] = useState(readRecentEmoji)
  useEffect(() => {
    const refresh = () => setRecent(readRecentEmoji())
    listeners.add(refresh)
    const unwatch = watchState((key) => {
      if (key === RECENT_KEY) refresh()
    })
    return () => {
      listeners.delete(refresh)
      unwatch()
    }
  }, [])
  return recent
}
